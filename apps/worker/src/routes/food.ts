import {
  DEFAULT_NUTRITION_SETTINGS,
  MEAL_TYPES,
  foodEntryCreateSchema,
  foodEntryUpdateSchema,
  foodEstimateRequestSchema,
  nutritionSettingsSchema,
  type FoodEntryDto,
  type FoodEstimateResponseDto,
  type FoodItem,
  type FoodPresetDto,
  type FoodPresetsResponseDto,
  type FoodTranscribeResponseDto,
  type MealType,
} from "@trailblazer/shared";
import { desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { foodEntries, nutritionSettings } from "../db/schema";
import type { AppEnv } from "../env";
import { getAiUsageSummary, recordAiUsage } from "../lib/aiUsage";
import { getDb } from "../lib/db";
import {
  AiNotConfiguredError,
  DEFAULT_GEMINI_MODEL,
  estimateFoodWithAi,
  GeminiApiError,
  transcribeFoodAudioWithAi,
} from "../lib/foodAi";
import { parseBody } from "../lib/validate";

export const foodRoutes = new Hono<AppEnv>();

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_AUDIO_TYPES = new Set([
  "audio/webm",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
  "audio/x-m4a",
  "audio/aac",
]);
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

function normalizeAudioMime(rawType: string): string {
  const base = rawType.split(";")[0]?.trim().toLowerCase() ?? "";
  return base === "audio/x-m4a" ? "audio/mp4" : base;
}

function normalizeMealKey(description: string): string {
  return description.trim().toLowerCase().replace(/\s+/g, " ");
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function toDto(row: typeof foodEntries.$inferSelect): FoodEntryDto {
  return {
    id: row.id,
    eatenAt: row.eatenAt,
    meal: (row.meal as MealType | null) ?? null,
    description: row.description,
    photoKey: row.photoKey ?? null,
    items: Array.isArray(row.items) ? (row.items as FoodItem[]) : [],
    kcal: row.kcal,
    kcalMin: row.kcalMin ?? null,
    kcalMax: row.kcalMax ?? null,
    proteinG: row.proteinG,
    carbsG: row.carbsG,
    fatG: row.fatG,
    confidence: (row.confidence as "low" | "medium" | "high" | null) ?? null,
    userCorrected: Boolean(row.userCorrected),
    createdAt: row.createdAt,
  };
}

async function loadUncertaintyThreshold(d1: D1Database): Promise<number> {
  const row = await getDb(d1).select().from(nutritionSettings).where(eq(nutritionSettings.id, 1)).get();
  if (!row) return DEFAULT_NUTRITION_SETTINGS.uncertaintyThresholdKcal;
  const parsed = nutritionSettingsSchema.safeParse(row.data);
  return parsed.success ? parsed.data.uncertaintyThresholdKcal : DEFAULT_NUTRITION_SETTINGS.uncertaintyThresholdKcal;
}

/**
 * Estimate calories & macros from text and/or a photo, with iterative clarification
 * when the calorie range exceeds the configured threshold (default 200 kcal).
 */
foodRoutes.post("/food/estimate", async (c) => {
  const ct = c.req.header("content-type") ?? "";
  let rawPayload: unknown = {};
  let imageBase64: string | null = null;
  let imageMediaType: "image/jpeg" | "image/png" | "image/webp" | null = null;
  let photoKey: string | null = null;

  if (ct.includes("multipart/form-data")) {
    const form = await c.req.formData();
    const payloadStr = form.get("payload");
    if (typeof payloadStr === "string" && payloadStr.trim()) {
      try {
        rawPayload = JSON.parse(payloadStr);
      } catch {
        return c.json({ error: "Invalid JSON in payload field" }, 400);
      }
    }
    const photo = form.get("photo");
    if (photo && typeof photo !== "string") {
      const file = photo as File;
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        return c.json({ error: "Unsupported image type. Use JPEG, PNG, or WebP." }, 400);
      }
      if (file.size > MAX_IMAGE_BYTES) {
        return c.json({ error: "Image too large (max 5 MB)." }, 400);
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
      const today = new Date().toISOString().slice(0, 10);
      photoKey = `food/${today}/${crypto.randomUUID()}.${ext}`;
      await c.env.UPLOADS.put(photoKey, bytes, { httpMetadata: { contentType: file.type } });
      imageBase64 = bytesToBase64(bytes);
      imageMediaType = file.type as "image/jpeg" | "image/png" | "image/webp";
    }
  } else {
    try {
      rawPayload = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
  }

  const parsed = foodEstimateRequestSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
  }
  const req = parsed.data;

  // If refining a previous photo estimate, re-read the photo from R2
  if (!photoKey && req.photoKey && req.photoKey.startsWith("food/")) {
    const obj = await c.env.UPLOADS.get(req.photoKey);
    if (obj) {
      const mime = obj.httpMetadata?.contentType ?? "image/jpeg";
      if (ALLOWED_IMAGE_TYPES.has(mime)) {
        const bytes = new Uint8Array(await obj.arrayBuffer());
        imageBase64 = bytesToBase64(bytes);
        imageMediaType = mime as "image/jpeg" | "image/png" | "image/webp";
        photoKey = req.photoKey;
      }
    }
  }

  if (!req.description.trim() && !imageBase64) {
    return c.json({ error: "Provide a meal description, a photo, or both." }, 400);
  }

  const threshold = await loadUncertaintyThreshold(c.env.DB);
  const model = c.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  try {
    const result = await estimateFoodWithAi(c.env, {
      description: req.description,
      meal: req.meal,
      imageBase64,
      imageMediaType,
      clarifications: req.clarifications,
      uncertaintyThresholdKcal: threshold,
    });
    await recordAiUsage(c.env.DB, {
      operation: "food_estimate",
      model: result.model,
      promptTokens: result.usage.promptTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
      status: "ok",
    });
    return c.json({
      photoKey,
      provider: result.provider,
      model: result.model,
      estimate: result.estimate,
    } satisfies FoodEstimateResponseDto);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      return c.json({ error: err.message }, 503);
    }
    const isRateLimited = err instanceof GeminiApiError && err.status === 429;
    await recordAiUsage(c.env.DB, {
      operation: "food_estimate",
      model,
      status: isRateLimited ? "rate_limited" : "error",
    });
    return c.json({ error: err instanceof Error ? err.message : "Food estimation failed" }, isRateLimited ? 429 : 502);
  }
});

/** Serve a stored food photo from R2 (protected by Access middleware). */
foodRoutes.get("/food/photo/:date/:file", async (c) => {
  const key = `food/${c.req.param("date")}/${c.req.param("file")}`;
  if (key.includes("..")) return c.json({ error: "invalid key" }, 400);
  const obj = await c.env.UPLOADS.get(key);
  if (!obj) return c.json({ error: "not found" }, 404);
  return new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "image/jpeg",
      "cache-control": "private, max-age=86400",
    },
  });
});

foodRoutes.post("/food/entries", async (c) => {
  const body = await parseBody(c, foodEntryCreateSchema);
  if (!body.ok) return body.res;
  const d = body.data;
  const eatenAt = d.eatenAt ?? (d.date ? `${d.date}T12:00:00.000Z` : new Date().toISOString());

  const [created] = await getDb(c.env.DB)
    .insert(foodEntries)
    .values({
      eatenAt,
      meal: d.meal ?? null,
      description: d.description,
      photoKey: d.photoKey ?? null,
      items: d.items,
      kcal: Math.round(d.kcal),
      kcalMin: d.kcalMin != null ? Math.round(d.kcalMin) : null,
      kcalMax: d.kcalMax != null ? Math.round(d.kcalMax) : null,
      proteinG: Math.round(d.proteinG * 10) / 10,
      carbsG: Math.round(d.carbsG * 10) / 10,
      fatG: Math.round(d.fatG * 10) / 10,
      confidence: d.confidence ?? null,
      userCorrected: d.userCorrected,
    })
    .returning();

  if (!created) return c.json({ error: "Failed to save meal" }, 500);
  return c.json({ entry: toDto(created) }, 201);
});

foodRoutes.patch("/food/entries/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid entry id" }, 400);

  const body = await parseBody(c, foodEntryUpdateSchema);
  if (!body.ok) return body.res;
  const d = body.data;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(foodEntries).where(eq(foodEntries.id, id)).get();
  if (!existing) return c.json({ error: "Entry not found" }, 404);

  const [updated] = await db
    .update(foodEntries)
    .set({
      ...(d.eatenAt !== undefined ? { eatenAt: d.eatenAt } : {}),
      ...(d.meal !== undefined ? { meal: d.meal } : {}),
      ...(d.description !== undefined ? { description: d.description } : {}),
      ...(d.items !== undefined ? { items: d.items } : {}),
      ...(d.kcal !== undefined ? { kcal: Math.round(d.kcal) } : {}),
      ...(d.kcalMin !== undefined ? { kcalMin: d.kcalMin != null ? Math.round(d.kcalMin) : null } : {}),
      ...(d.kcalMax !== undefined ? { kcalMax: d.kcalMax != null ? Math.round(d.kcalMax) : null } : {}),
      ...(d.proteinG !== undefined ? { proteinG: Math.round(d.proteinG * 10) / 10 } : {}),
      ...(d.carbsG !== undefined ? { carbsG: Math.round(d.carbsG * 10) / 10 } : {}),
      ...(d.fatG !== undefined ? { fatG: Math.round(d.fatG * 10) / 10 } : {}),
      userCorrected: true,
    })
    .where(eq(foodEntries.id, id))
    .returning();

  if (!updated) return c.json({ error: "Failed to update meal" }, 500);
  return c.json({ entry: toDto(updated) });
});

/**
 * Transcribe spoken meal dictation via Gemini audio (fallback for browsers/WebViews without Web Speech API).
 */
foodRoutes.post("/food/transcribe", async (c) => {
  const ct = c.req.header("content-type") ?? "";
  if (!ct.includes("multipart/form-data")) {
    return c.json({ error: "Expected multipart/form-data with an audio file." }, 400);
  }
  const form = await c.req.formData();
  const audio = form.get("audio");
  if (!audio || typeof audio === "string") {
    return c.json({ error: "Missing audio file." }, 400);
  }
  const file = audio as File;
  const mimeType = normalizeAudioMime(file.type || "audio/webm");
  if (!ALLOWED_AUDIO_TYPES.has(mimeType)) {
    return c.json({ error: "Unsupported audio type." }, 400);
  }
  if (file.size === 0) {
    return c.json({ error: "Audio clip is empty." }, 400);
  }
  if (file.size > MAX_AUDIO_BYTES) {
    return c.json({ error: "Audio clip too large (max 10 MB)." }, 400);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const model = c.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  try {
    const result = await transcribeFoodAudioWithAi(c.env, {
      audioBase64: bytesToBase64(bytes),
      mimeType,
    });
    await recordAiUsage(c.env.DB, {
      operation: "food_transcribe",
      model: result.model,
      promptTokens: result.usage.promptTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
      status: "ok",
    });
    return c.json({
      transcript: result.transcript,
      provider: result.provider,
      model: result.model,
    } satisfies FoodTranscribeResponseDto);
  } catch (err) {
    if (err instanceof AiNotConfiguredError) {
      return c.json({ error: err.message }, 503);
    }
    const isRateLimited = err instanceof GeminiApiError && err.status === 429;
    await recordAiUsage(c.env.DB, {
      operation: "food_transcribe",
      model,
      status: isRateLimited ? "rate_limited" : "error",
    });
    return c.json({ error: err instanceof Error ? err.message : "Audio transcription failed" }, isRateLimited ? 429 : 502);
  }
});

/** Daily (midnight PT reset) & 7-day Gemini API usage summary for the Today tab. */
foodRoutes.get("/ai/usage", async (c) => {
  const model = c.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  return c.json(await getAiUsageSummary(c.env.DB, model));
});

/**
 * Return deduplicated past meals ranked by frequency & recency for 1-tap re-logging.
 */
foodRoutes.get("/food/presets", async (c) => {
  const mealParam = c.req.query("meal");
  const mealFilter: MealType | null =
    mealParam && (MEAL_TYPES as readonly string[]).includes(mealParam) ? (mealParam as MealType) : null;
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const rawLimit = Number(c.req.query("limit"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 20;

  const rows = await getDb(c.env.DB)
    .select()
    .from(foodEntries)
    .orderBy(desc(foodEntries.eatenAt), desc(foodEntries.id))
    .limit(500);

  const grouped = new Map<string, FoodPresetDto>();
  for (const row of rows) {
    const key = normalizeMealKey(row.description);
    if (!key) continue;
    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      grouped.set(key, {
        key,
        description: row.description.trim(),
        meal: (row.meal as MealType | null) ?? null,
        photoKey: row.photoKey ?? null,
        items: Array.isArray(row.items) ? (row.items as FoodItem[]) : [],
        kcal: row.kcal,
        kcalMin: row.kcalMin ?? null,
        kcalMax: row.kcalMax ?? null,
        proteinG: row.proteinG,
        carbsG: row.carbsG,
        fatG: row.fatG,
        count: 1,
        lastEatenAt: row.eatenAt,
      });
    }
  }

  let presets = Array.from(grouped.values());
  if (q) {
    presets = presets.filter(
      (p) =>
        p.key.includes(q) ||
        p.items.some((i) => i.name.toLowerCase().includes(q)),
    );
  }

  const nowMs = Date.now();
  const score = (p: FoodPresetDto): number => {
    const eatenMs = Date.parse(p.lastEatenAt);
    const ageDays = Number.isFinite(eatenMs) ? Math.max(0, (nowMs - eatenMs) / 86_400_000) : 30;
    const recencyBonus = Math.max(0, 14 - ageDays) * 0.5;
    return p.count * 10 + recencyBonus;
  };

  presets.sort((a, b) => {
    if (mealFilter) {
      const aMatch = a.meal === mealFilter ? 1 : 0;
      const bMatch = b.meal === mealFilter ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
    }
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return b.lastEatenAt.localeCompare(a.lastEatenAt);
  });

  return c.json({ presets: presets.slice(0, limit) } satisfies FoodPresetsResponseDto);
});

foodRoutes.delete("/food/entries/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid entry id" }, 400);

  const db = getDb(c.env.DB);
  const existing = await db.select().from(foodEntries).where(eq(foodEntries.id, id)).get();
  if (!existing) return c.json({ error: "Entry not found" }, 404);

  await db.delete(foodEntries).where(eq(foodEntries.id, id));
  if (existing.photoKey?.startsWith("food/")) {
    const remaining = await db
      .select({ count: sql<number>`count(*)` })
      .from(foodEntries)
      .where(eq(foodEntries.photoKey, existing.photoKey))
      .get();
    if ((remaining?.count ?? 0) === 0) {
      await c.env.UPLOADS.delete(existing.photoKey).catch(() => {});
    }
  }
  return c.json({ ok: true });
});
