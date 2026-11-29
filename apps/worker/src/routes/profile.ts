import {
  athleteProfileSchema,
  basicProfileUpdateSchema,
  bodyspecImportSchema,
  dexaScanValuesSchema,
  type AthleteProfile,
  type DexaScanDto,
  type DexaScanValues,
  type LatestScaleDto,
  type ProfileDto,
} from "@trailblazer/shared";
import { desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { athleteProfile, bodyMeasurements, dexaScans } from "../db/schema";
import type { AppEnv } from "../env";
import { extractBodySpecCacheId, fetchBodySpecReport } from "../lib/bodyspec";
import { getDb } from "../lib/db";
import { parseBody } from "../lib/validate";

export const profileRoutes = new Hono<AppEnv>();

const ALLOWED_AVATAR_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

function defaultAthleteProfile(overrides: {
  age?: number;
  sex?: AthleteProfile["sex"];
  weightKg?: number;
  heightCm?: number | null;
  bodyFatPct?: number | null;
  avatarKey?: string | null;
  profileUpdatedAt?: string | null;
}): AthleteProfile {
  return {
    age: overrides.age ?? 35,
    sex: overrides.sex ?? "unspecified",
    experience: "intermediate",
    weightKg: overrides.weightKg ?? 70,
    heightCm: overrides.heightCm ?? null,
    bodyFatPct: overrides.bodyFatPct ?? null,
    avatarKey: overrides.avatarKey ?? null,
    profileUpdatedAt: overrides.profileUpdatedAt ?? null,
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
  const weightKg =
    row.fatMassKg != null && row.leanMassKg != null
      ? Math.round((row.fatMassKg + row.leanMassKg + (row.boneMassKg ?? 0)) * 10) / 10
      : null;
  return {
    id: row.id,
    scanDate: row.scanDate,
    status: row.status,
    r2Key: row.r2Key,
    sourceUrl: row.sourceUrl ?? null,
    weightKg,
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
    db.select().from(dexaScans).orderBy(desc(dexaScans.scanDate), desc(dexaScans.id)).limit(20),
  ]);

  const parsed = profileRow ? athleteProfileSchema.safeParse(profileRow.data) : null;
  const profile = parsed?.success ? parsed.data : null;
  const completed = Boolean(profile?.profileUpdatedAt);

  const latestScale: LatestScaleDto | null = latestWeight
    ? {
        measuredAt: latestWeight.measuredAt,
        weightKg: latestWeight.weightKg,
        fatPct: latestWeight.fatPct ?? null,
        muscleKg: latestWeight.muscleKg ?? null,
        bmrKcal: latestWeight.bmrKcal ?? null,
        source: latestWeight.source,
      }
    : null;

  return {
    profile,
    completed,
    latestScaleWeightKg: latestScale?.weightKg ?? null,
    latestScaleFatPct: latestScale?.fatPct ?? null,
    latestScale,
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
        heightCm: body.data.heightCm !== undefined ? body.data.heightCm : (existingParsed.data.heightCm ?? null),
        bodyFatPct: body.data.bodyFatPct !== undefined ? body.data.bodyFatPct : (existingParsed.data.bodyFatPct ?? null),
        profileUpdatedAt: now,
      }
    : defaultAthleteProfile({
        age: body.data.age,
        sex: body.data.sex,
        weightKg: body.data.weightKg,
        heightCm: body.data.heightCm ?? null,
        bodyFatPct: body.data.bodyFatPct ?? null,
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

/** Upload a profile picture, store in R2, and save avatarKey on athlete_profile. */
profileRoutes.post("/profile/avatar", async (c) => {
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
  if (!ALLOWED_AVATAR_TYPES.has(file.type)) {
    return c.json({ error: "Unsupported image type. Use JPEG, PNG, or WebP." }, 400);
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return c.json({ error: "Image too large (max 5 MB)." }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const avatarKey = `profile/avatar-${crypto.randomUUID()}.${ext}`;
  await c.env.UPLOADS.put(avatarKey, bytes, { httpMetadata: { contentType: file.type } });

  const db = getDb(c.env.DB);
  const now = new Date().toISOString();
  const existingRow = await db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  const existingParsed = existingRow ? athleteProfileSchema.safeParse(existingRow.data) : null;
  const oldKey = existingParsed?.success ? existingParsed.data.avatarKey : null;

  const updated: AthleteProfile = existingParsed?.success
    ? { ...existingParsed.data, avatarKey }
    : defaultAthleteProfile({ avatarKey });

  await db
    .insert(athleteProfile)
    .values({ id: 1, data: updated, updatedAt: now })
    .onConflictDoUpdate({
      target: athleteProfile.id,
      set: { data: updated, updatedAt: now },
    });

  if (oldKey && oldKey.startsWith("profile/") && oldKey !== avatarKey) {
    await c.env.UPLOADS.delete(oldKey).catch(() => {});
  }

  return c.json(await buildProfileDto(c.env.DB));
});

/** Serve the current profile picture from R2. */
profileRoutes.get("/profile/avatar", async (c) => {
  const row = await getDb(c.env.DB).select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  const parsed = row ? athleteProfileSchema.safeParse(row.data) : null;
  const key = parsed?.success ? parsed.data.avatarKey : null;
  if (!key || !key.startsWith("profile/")) return c.json({ error: "not found" }, 404);
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.json({ error: "not found" }, 404);
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "image/jpeg",
      "cache-control": "private, max-age=3600",
    },
  });
});

/** Automatically sync DEXA body fat %, total mass (if present), and scan date into About You. */
async function syncProfileFromDexa(d1: D1Database, values: DexaScanValues) {
  const db = getDb(d1);
  const now = new Date().toISOString();
  const row = await db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  const parsed = row ? athleteProfileSchema.safeParse(row.data) : null;
  const current = parsed?.success ? parsed.data : defaultAthleteProfile({});

  let derivedWeightKg = current.weightKg;
  if (values.fatMassKg != null && values.leanMassKg != null) {
    const total = values.fatMassKg + values.leanMassKg + (values.boneMassKg ?? 0);
    if (total >= 30 && total <= 250) {
      derivedWeightKg = Math.round(total * 10) / 10;
    }
  }

  const updated: AthleteProfile = {
    ...current,
    weightKg: derivedWeightKg,
    bodyFatPct: values.totalFatPct != null ? Math.round(values.totalFatPct * 10) / 10 : (current.bodyFatPct ?? null),
    dexa: { recent: true, date: values.scanDate },
  };

  await db
    .insert(athleteProfile)
    .values({ id: 1, data: updated, updatedAt: now })
    .onConflictDoUpdate({
      target: athleteProfile.id,
      set: { data: updated, updatedAt: now },
    });
}

/**
 * Import one or more DEXA scans from a BodySpec shared report link.
 * Deduplicates by scan_date (updating existing row if re-imported) and auto-updates About You.
 */
profileRoutes.post("/dexa/import-link", async (c) => {
  const body = await parseBody(c, bodyspecImportSchema);
  if (!body.ok) return body.res;

  const cacheId = extractBodySpecCacheId(body.data.url);
  if (!cacheId) {
    return c.json(
      { error: "Not a valid BodySpec shared DEXA link (expected https://www.bodyspec.com/shared-dexa/<id>)." },
      400,
    );
  }

  let scans;
  try {
    scans = await fetchBodySpecReport(cacheId);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not fetch BodySpec report." }, 502);
  }

  const db = getDb(c.env.DB);
  const saved: DexaScanDto[] = [];

  for (const s of scans) {
    const existing = await db.select().from(dexaScans).where(eq(dexaScans.scanDate, s.scanDate)).get();
    if (existing) {
      const [updated] = await db
        .update(dexaScans)
        .set({
          status: "confirmed",
          sourceUrl: s.sourceUrl,
          totalFatPct: s.totalFatPct,
          fatMassKg: s.fatMassKg,
          leanMassKg: s.leanMassKg,
          boneMassKg: s.boneMassKg,
          visceralFatG: s.visceralFatG,
          boneDensityTScore: s.boneDensityTScore,
          bmrKcal: s.bmrKcal,
          regions: s.regions,
          extracted: s.extracted,
        })
        .where(eq(dexaScans.id, existing.id))
        .returning();
      if (updated) saved.push(toDexaDto(updated));
    } else {
      const [created] = await db
        .insert(dexaScans)
        .values({
          scanDate: s.scanDate,
          status: "confirmed",
          r2Key: `bodyspec:${cacheId}`,
          sourceUrl: s.sourceUrl,
          totalFatPct: s.totalFatPct,
          fatMassKg: s.fatMassKg,
          leanMassKg: s.leanMassKg,
          boneMassKg: s.boneMassKg,
          visceralFatG: s.visceralFatG,
          boneDensityTScore: s.boneDensityTScore,
          bmrKcal: s.bmrKcal,
          regions: s.regions,
          extracted: s.extracted,
        })
        .returning();
      if (created) saved.push(toDexaDto(created));
    }
  }

  // Sync the most recent scan into About You
  const newest = scans[0];
  if (newest) {
    await syncProfileFromDexa(c.env.DB, {
      scanDate: newest.scanDate,
      totalFatPct: newest.totalFatPct,
      fatMassKg: newest.fatMassKg,
      leanMassKg: newest.leanMassKg,
      boneMassKg: newest.boneMassKg,
      visceralFatG: newest.visceralFatG,
      boneDensityTScore: newest.boneDensityTScore,
      bmrKcal: newest.bmrKcal,
    });
  }

  return c.json({ imported: saved.length, scans: saved, profile: await buildProfileDto(c.env.DB) }, 201);
});

/** Save a confirmed DEXA scan manually (optional fallback). */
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
  await syncProfileFromDexa(c.env.DB, v);
  return c.json({ scan: toDexaDto(created) }, 201);
});

/** Edit a DEXA scan. */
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
  if (!updated) return c.json({ error: "Failed to update DEXA scan" }, 500);
  await syncProfileFromDexa(c.env.DB, v);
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
