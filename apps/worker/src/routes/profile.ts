import {
  athleteProfileSchema,
  basicProfileUpdateSchema,
  dexaScanValuesSchema,
  type AthleteProfile,
  type DexaScanDto,
  type ProfileDto,
} from "@trailblazer/shared";
import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { athleteProfile, bodyMeasurements, dexaScans } from "../db/schema";
import type { AppEnv } from "../env";
import { getDb } from "../lib/db";
import { extractDexaWithGemini } from "../lib/dexaAi";
import { AiNotConfiguredError } from "../lib/foodAi";
import { parseBody } from "../lib/validate";

export const profileRoutes = new Hono<AppEnv>();

const ALLOWED_DEXA_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
const MAX_DEXA_BYTES = 10 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function defaultAthleteProfile(basic: {
  age: number;
  sex: AthleteProfile["sex"];
  weightKg: number;
  heightCm?: number | null;
  profileUpdatedAt: string;
}): AthleteProfile {
  return {
    age: basic.age,
    sex: basic.sex,
    experience: "intermediate",
    weightKg: basic.weightKg,
    heightCm: basic.heightCm ?? null,
    profileUpdatedAt: basic.profileUpdatedAt,
    current: { weeklyHours: 5, sessionsPerWeek: 4, longestSessionMin: 90 },
    availability: { days: [1, 3, 5, 6], longDay: 6, maxWeeklyHours: 8, maxWeekdayMin: 75, backToBack: false },
    sports: [],
    activities: [],
    workouts: { structured: true, strengthPerWeek: 2, strengthAccess: "gym", mobilityPerWeek: 2 },
    terrain: { maxLocalClimbM: 300, treadmillIncline: false, stairs: false },
    injuries: "",
    dexa: { recent: false, date: null },
    maxHr: null,
    restingHr: null,
  };
}

function toDexaDto(row: typeof dexaScans.$inferSelect): DexaScanDto {
  return {
    id: row.id,
    scanDate: row.scanDate,
    status: row.status,
    r2Key: row.r2Key,
    totalFatPct: row.totalFatPct ?? null,
    fatMassKg: row.fatMassKg ?? null,
    leanMassKg: row.leanMassKg ?? null,
    boneMassKg: row.boneMassKg ?? null,
    visceralFatG: row.visceralFatG ?? null,
    boneDensityTScore: row.boneDensityTScore ?? null,
    bmrKcal: row.bmrKcal ?? null,
    createdAt: row.createdAt,
  };
}

async function buildProfileDto(d1: D1Database): Promise<ProfileDto> {
  const db = getDb(d1);
  const [profileRow, latestWeight, scans] = await Promise.all([
    db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get(),
    db.select().from(bodyMeasurements).orderBy(desc(bodyMeasurements.measuredAt)).limit(1).get(),
    db.select().from(dexaScans).orderBy(desc(dexaScans.scanDate), desc(dexaScans.id)).limit(10),
  ]);

  const parsed = profileRow ? athleteProfileSchema.safeParse(profileRow.data) : null;
  const profile = parsed?.success ? parsed.data : null;
  const completed = Boolean(profile?.profileUpdatedAt);

  return {
    profile,
    completed,
    latestScaleWeightKg: latestWeight?.weightKg ?? null,
    dexaScans: scans.map(toDexaDto),
  };
}

profileRoutes.get("/profile", async (c) => {
  return c.json(await buildProfileDto(c.env.DB));
});

profileRoutes.put("/profile", async (c) => {
  const body = await parseBody(c, basicProfileUpdateSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const now = new Date().toISOString();
  const existingRow = await db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  const existingParsed = existingRow ? athleteProfileSchema.safeParse(existingRow.data) : null;

  const merged: AthleteProfile = existingParsed?.success
    ? {
        ...existingParsed.data,
        age: body.data.age,
        sex: body.data.sex,
        weightKg: body.data.weightKg,
        heightCm: body.data.heightCm ?? existingParsed.data.heightCm ?? null,
        profileUpdatedAt: now,
      }
    : defaultAthleteProfile({
        age: body.data.age,
        sex: body.data.sex,
        weightKg: body.data.weightKg,
        heightCm: body.data.heightCm ?? null,
        profileUpdatedAt: now,
      });

  await db
    .insert(athleteProfile)
    .values({ id: 1, data: merged, updatedAt: now })
    .onConflictDoUpdate({
      target: athleteProfile.id,
      set: { data: merged, updatedAt: now },
    });

  return c.json(await buildProfileDto(c.env.DB));
});

async function syncProfileDexaFlag(d1: D1Database, scanDate: string) {
  const db = getDb(d1);
  const row = await db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  if (!row) return;
  const parsed = athleteProfileSchema.safeParse(row.data);
  if (!parsed.success) return;
  const updated: AthleteProfile = { ...parsed.data, dexa: { recent: true, date: scanDate } };
  await db
    .update(athleteProfile)
    .set({ data: updated, updatedAt: new Date().toISOString() })
    .where(eq(athleteProfile.id, 1));
}

/** Upload a DEXA PDF or photo, store in R2, extract metrics with Gemini, and return for review. */
profileRoutes.post("/dexa/upload", async (c) => {
  const ct = c.req.header("content-type") ?? "";
  if (!ct.includes("multipart/form-data")) {
    return c.json({ error: "Expected multipart/form-data with a 'file' field." }, 400);
  }
  const form = await c.req.formData();
  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    return c.json({ error: "Missing 'file' upload." }, 400);
  }
  const file = fileEntry as File;
  if (!ALLOWED_DEXA_TYPES.has(file.type)) {
    return c.json({ error: "Unsupported file type. Upload a PDF, JPEG, PNG, or WebP." }, 400);
  }
  if (file.size > MAX_DEXA_BYTES) {
    return c.json({ error: "File too large (max 10 MB)." }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext =
    file.type === "application/pdf"
      ? "pdf"
      : file.type === "image/png"
        ? "png"
        : file.type === "image/webp"
          ? "webp"
          : "jpg";
  const today = new Date().toISOString().slice(0, 10);
  const r2Key = `dexa/${today}/${crypto.randomUUID()}.${ext}`;
  await c.env.UPLOADS.put(r2Key, bytes, { httpMetadata: { contentType: file.type } });

  try {
    const { values, raw } = await extractDexaWithGemini(c.env, bytesToBase64(bytes), file.type);
    const [created] = await getDb(c.env.DB)
      .insert(dexaScans)
      .values({
        scanDate: values.scanDate,
        status: "review",
        r2Key,
        totalFatPct: values.totalFatPct ?? null,
        fatMassKg: values.fatMassKg ?? null,
        leanMassKg: values.leanMassKg ?? null,
        boneMassKg: values.boneMassKg ?? null,
        visceralFatG: values.visceralFatG ?? null,
        boneDensityTScore: values.boneDensityTScore ?? null,
        bmrKcal: values.bmrKcal ?? null,
        extracted: raw,
      })
      .returning();
    if (!created) return c.json({ error: "Failed to save DEXA scan" }, 500);
    return c.json({ scan: toDexaDto(created) }, 201);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      return c.json({ error: err.message }, 503);
    }
    return c.json({ error: err instanceof Error ? err.message : "DEXA extraction failed" }, 502);
  }
});

/** Save a confirmed DEXA scan manually (no file upload required). */
profileRoutes.post("/dexa/manual", async (c) => {
  const body = await parseBody(c, dexaScanValuesSchema);
  if (!body.ok) return body.res;
  const v = body.data;
  const [created] = await getDb(c.env.DB)
    .insert(dexaScans)
    .values({
      scanDate: v.scanDate,
      status: "confirmed",
      r2Key: "manual",
      totalFatPct: v.totalFatPct ?? null,
      fatMassKg: v.fatMassKg ?? null,
      leanMassKg: v.leanMassKg ?? null,
      boneMassKg: v.boneMassKg ?? null,
      visceralFatG: v.visceralFatG ?? null,
      boneDensityTScore: v.boneDensityTScore ?? null,
      bmrKcal: v.bmrKcal ?? null,
    })
    .returning();
  if (!created) return c.json({ error: "Failed to save DEXA scan" }, 500);
  await syncProfileDexaFlag(c.env.DB, v.scanDate);
  return c.json({ scan: toDexaDto(created) }, 201);
});

/** Confirm or edit a DEXA scan after reviewing extracted values. */
profileRoutes.patch("/dexa/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid scan id" }, 400);

  const body = await parseBody(c, dexaScanValuesSchema);
  if (!body.ok) return body.res;
  const v = body.data;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(dexaScans).where(eq(dexaScans.id, id)).get();
  if (!existing) return c.json({ error: "DEXA scan not found" }, 404);

  const [updated] = await db
    .update(dexaScans)
    .set({
      scanDate: v.scanDate,
      status: "confirmed",
      totalFatPct: v.totalFatPct ?? null,
      fatMassKg: v.fatMassKg ?? null,
      leanMassKg: v.leanMassKg ?? null,
      boneMassKg: v.boneMassKg ?? null,
      visceralFatG: v.visceralFatG ?? null,
      boneDensityTScore: v.boneDensityTScore ?? null,
      bmrKcal: v.bmrKcal ?? null,
    })
    .where(eq(dexaScans.id, id))
    .returning();
  if (!updated) return c.json({ error: "Failed to confirm DEXA scan" }, 500);
  await syncProfileDexaFlag(c.env.DB, v.scanDate);
  return c.json({ scan: toDexaDto(updated) });
});

profileRoutes.delete("/dexa/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid scan id" }, 400);

  const db = getDb(c.env.DB);
  const existing = await db.select().from(dexaScans).where(eq(dexaScans.id, id)).get();
  if (!existing) return c.json({ error: "DEXA scan not found" }, 404);

  await db.delete(dexaScans).where(eq(dexaScans.id, id));
  if (existing.r2Key.startsWith("dexa/")) {
    await c.env.UPLOADS.delete(existing.r2Key).catch(() => {});
  }
  return c.json({ ok: true });
});
