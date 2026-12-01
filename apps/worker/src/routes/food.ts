import {
  DEFAULT_NUTRITION_SETTINGS,
  MEAL_TYPES,
  foodEntryClarifySchema,
  foodEntryCreateSchema,
  foodEntryUpdateSchema,
  foodEstimateRequestSchema,
  mealTypeSchema,
  nutritionSettingsSchema,
  type FoodClarificationTurn,
  type FoodEntryDto,
  type FoodEstimateResponseDto,
  type FoodEstimationMeta,
  type FoodItem,
  type FoodPresetDto,
  type FoodPresetsResponseDto,
  type FoodTranscribeResponseDto,
  type MealType,
} from "@trailblazer/shared";
import { desc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { foodEntries, nutritionSettings } from "../db/schema";
import type { AppEnv, Env } from "../env";
import { getAiUsageSummary, recordAiUsage } from "../lib/aiUsage";
import { getDb } from "../lib/db";
import {
  AiNotConfiguredError,
  DEFAULT_GEMINI_MODEL,
  estimateFoodWithAi,
  FALLBACK_GEMINI_MODEL,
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
    status: row.status,
    estimationMeta: (row.estimationMeta as FoodEstimationMeta | null) ?? null,
    userCorrected: Boolean(row.userCorrected),
    createdAt: row.createdAt,
  };
}

const foodLogAsyncSchema = z.object({
  description: z.string().max(2000).default(""),
  meal: mealTypeSchema.nullable().optional(),
  eatenAt: z.iso.datetime({ offset: true }).optional(),
  date: z.iso.date().optional(),
});

const ATTEMPTS_PER_MODEL = 3;
const MAX_ESTIMATE_ATTEMPTS = ATTEMPTS_PER_MODEL * 2;
/**
 * Delays (seconds) after failed attempts 1..5:
 *   1 -> 2 (+15s, primary 2/3)
 *   2 -> 3 (+45s, primary 3/3)
 *   3 -> 4 (+5s,  fallback 1/3)
 *   4 -> 5 (+15s, fallback 2/3)
 *   5 -> 6 (+45s, fallback 3/3)
 */
const RETRY_DELAYS_S = [15, 45, 5, 15, 45] as const;

function modelForAttempt(env: Env, attempt: number): string {
  const primary = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  return attempt <= ATTEMPTS_PER_MODEL ? primary : FALLBACK_GEMINI_MODEL;
}

function isRetryableAiError(err: unknown): boolean {
  if (err instanceof GeminiApiError) {
    return err.status === 429 || err.status === 500 || err.status === 502 || err.status === 503 || err.status === 504;
  }
  if (err instanceof Error) {
    return err.name === "AbortError" || err.name === "TimeoutError" || /timeout|network|fetch failed/i.test(err.message);
  }
  return false;
}

function friendlyAiError(err: unknown): string {
  if (err instanceof GeminiApiError) {
    if (err.status === 503) return "Gemini is temporarily overloaded (503). Enter calories manually or retry.";
    if (err.status === 429) return "Gemini rate limit reached (429). Enter calories manually or retry later.";
  }
  return err instanceof Error ? err.message : "Food estimation failed";
}

async function runAsyncFoodEstimation(
  env: Env,
  entryId: number,
  params: {
    description: string;
    meal?: MealType | null;
    photoKey?: string | null;
    clarifications?: FoodClarificationTurn[];
    attempt?: number;
  },
): Promise<void> {
  const db = getDb(env.DB);
  const attempt = params.attempt ?? 1;
  const activeModel = modelForAttempt(env, attempt);

  // Bail out if the entry was deleted or the user already entered calories manually.
  const current = await db.select().from(foodEntries).where(eq(foodEntries.id, entryId)).get();
  if (!current || current.userCorrected || current.status === "done") return;

  let imageBase64: string | null = null;
  let imageMediaType: "image/jpeg" | "image/png" | "image/webp" | null = null;

  if (params.photoKey && params.photoKey.startsWith("food/")) {
    const obj = await env.UPLOADS.get(params.photoKey);
    if (obj) {
      const mime = obj.httpMetadata?.contentType ?? "image/jpeg";
      if (ALLOWED_IMAGE_TYPES.has(mime)) {
        const bytes = new Uint8Array(await obj.arrayBuffer());
        imageBase64 = bytesToBase64(bytes);
        imageMediaType = mime as "image/jpeg" | "image/png" | "image/webp";
      }
    }
  }

  const threshold = await loadUncertaintyThreshold(env.DB);
  try {
    const result = await estimateFoodWithAi(
      env,
      {
        description: params.description,
        meal: params.meal ?? undefined,
        imageBase64,
        imageMediaType,
        clarifications: params.clarifications ?? [],
        uncertaintyThresholdKcal: threshold,
      },
      fetch,
      activeModel,
    );
    await recordAiUsage(env.DB, {
      operation: "food_estimate",
      model: result.model,
      promptTokens: result.usage.promptTokens,
      outputTokens: result.usage.outputTokens,
      totalTokens: result.usage.totalTokens,
      status: "ok",
    });

    // Re-check in case user manually edited while Gemini was in flight.
    const latest = await db.select().from(foodEntries).where(eq(foodEntries.id, entryId)).get();
    if (!latest || latest.userCorrected) return;

    const est = result.estimate;
    const status = est.needsClarification ? "needs_info" : "done";
    const meta: FoodEstimationMeta = {
      followUpQuestions: est.needsClarification ? est.followUpQuestions : [],
      clarifications: params.clarifications ?? [],
      notes: est.notes,
      error: null,
      attempt,
      maxAttempts: MAX_ESTIMATE_ATTEMPTS,
      nextRetryAt: null,
      model: result.model,
    };

    const descFallback =
      params.description.trim() || est.items.map((i) => i.name).join(", ") || "Logged meal";

    await db
      .update(foodEntries)
      .set({
        description: descFallback,
        items: est.items,
        kcal: Math.round(est.totalKcal),
        kcalMin: Math.round(est.kcalMin),
        kcalMax: Math.round(est.kcalMax),
        proteinG: Math.round(est.proteinG * 10) / 10,
        carbsG: Math.round(est.carbsG * 10) / 10,
        fatG: Math.round(est.fatG * 10) / 10,
        confidence: est.confidence,
        status,
        estimationMeta: meta,
      })
      .where(eq(foodEntries.id, entryId));
  } catch (err) {
    const isRateLimited = err instanceof GeminiApiError && err.status === 429;
    await recordAiUsage(env.DB, {
      operation: "food_estimate",
      model: activeModel,
      status: isRateLimited ? "rate_limited" : "error",
    });

    // Exponential backoff via Cloudflare Queue: 3x primary model, then 3x fallback model on transient errors.
    if (attempt < MAX_ESTIMATE_ATTEMPTS && isRetryableAiError(err) && env.JOBS) {
      const nextAttempt = attempt + 1;
      const nextModel = modelForAttempt(env, nextAttempt);
      const nextInModel = ((nextAttempt - 1) % ATTEMPTS_PER_MODEL) + 1;
      const delaySeconds = RETRY_DELAYS_S[attempt - 1] ?? 45;
      const nextRetryAt = new Date(Date.now() + delaySeconds * 1000).toISOString();
      const switchingToFallback = nextAttempt === ATTEMPTS_PER_MODEL + 1;
      try {
        await env.JOBS.send(
          { kind: "food.estimate", entryId, attempt: nextAttempt },
          { delaySeconds },
        );
        const retryMeta: FoodEstimationMeta = {
          clarifications: params.clarifications ?? [],
          attempt,
          maxAttempts: MAX_ESTIMATE_ATTEMPTS,
          nextRetryAt,
          model: nextModel,
          error: switchingToFallback
            ? `Primary model busy — switching to ${nextModel} (1/${ATTEMPTS_PER_MODEL})…`
            : `Gemini busy — retrying on ${nextModel} (${nextInModel}/${ATTEMPTS_PER_MODEL})…`,
        };
        await db
          .update(foodEntries)
          .set({ status: "estimating", estimationMeta: retryMeta })
          .where(eq(foodEntries.id, entryId));
        return;
      } catch {
        /* fall through to error state if queue enqueue fails */
      }
    }

    const meta: FoodEstimationMeta = {
      clarifications: params.clarifications ?? [],
      attempt,
      maxAttempts: MAX_ESTIMATE_ATTEMPTS,
      nextRetryAt: null,
      model: activeModel,
      error: friendlyAiError(err),
    };
    await db
      .update(foodEntries)
      .set({ status: "error", estimationMeta: meta })
      .where(eq(foodEntries.id, entryId));
  }
}

/** Queue consumer entrypoint for delayed exponential retries. */
export async function processFoodEstimationJob(env: Env, entryId: number, attempt: number): Promise<void> {
  const row = await getDb(env.DB).select().from(foodEntries).where(eq(foodEntries.id, entryId)).get();
  if (!row || row.userCorrected || row.status === "done") return;
  const prevMeta = (row.estimationMeta as FoodEstimationMeta | null) ?? {};
  await runAsyncFoodEstimation(env, row.id, {
    description: row.description,
    meal: (row.meal as MealType | null) ?? null,
    photoKey: row.photoKey,
    clarifications: prevMeta.clarifications ?? [],
    attempt,
  });
}

function scheduleBackground(c: { executionCtx: { waitUntil(promise: Promise<unknown>): void } }, p: Promise<unknown>) {
  try {
    c.executionCtx.waitUntil(p);
  } catch {
    void p;
  }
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

  const prevMeta = (existing.estimationMeta as FoodEstimationMeta | null) ?? {};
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
      status: "done",
      estimationMeta: { ...prevMeta, followUpQuestions: [], error: null, nextRetryAt: null },
      userCorrected: true,
    })
    .where(eq(foodEntries.id, id))
    .returning();

  if (!updated) return c.json({ error: "Failed to update meal" }, 500);
  return c.json({ entry: toDto(updated) });
});

/**
 * Instant meal log: immediately creates the food_entries row with status="estimating"
 * (empty calories) and runs Gemini asynchronously via waitUntil.
 */
foodRoutes.post("/food/log-async", async (c) => {
  const ct = c.req.header("content-type") ?? "";
  let rawPayload: unknown = {};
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
    }
  } else {
    try {
      rawPayload = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
  }

  const parsed = foodLogAsyncSchema.safeParse(rawPayload);
  if (!parsed.success) {
    return c.json({ error: "Validation failed", details: parsed.error.flatten() }, 400);
  }
  const d = parsed.data;
  if (!d.description.trim() && !photoKey) {
    return c.json({ error: "Provide a meal description, a photo, or both." }, 400);
  }

  const eatenAt = d.eatenAt ?? (d.date ? `${d.date}T12:00:00.000Z` : new Date().toISOString());
  const [created] = await getDb(c.env.DB)
    .insert(foodEntries)
    .values({
      eatenAt,
      meal: d.meal ?? null,
      description: d.description.trim() || "Photo meal",
      photoKey,
      items: [],
      kcal: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      status: "estimating",
      estimationMeta: null,
      userCorrected: false,
    })
    .returning();

  if (!created) return c.json({ error: "Failed to save meal" }, 500);

  scheduleBackground(
    c,
    runAsyncFoodEstimation(c.env, created.id, {
      description: d.description,
      meal: d.meal ?? null,
      photoKey,
    }),
  );

  return c.json({ entry: toDto(created) }, 201);
});

/** Submit follow-up answers for a needs_info meal and re-run Gemini asynchronously. */
foodRoutes.post("/food/entries/:id/clarify", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid entry id" }, 400);

  const body = await parseBody(c, foodEntryClarifySchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(foodEntries).where(eq(foodEntries.id, id)).get();
  if (!existing) return c.json({ error: "Entry not found" }, 404);

  const prevMeta = (existing.estimationMeta as FoodEstimationMeta | null) ?? {};
  const clarifications = [...(prevMeta.clarifications ?? []), ...body.data.answers];

  const [updated] = await db
    .update(foodEntries)
    .set({
      status: "estimating",
      estimationMeta: { clarifications, followUpQuestions: [], error: null },
    })
    .where(eq(foodEntries.id, id))
    .returning();

  if (!updated) return c.json({ error: "Failed to update entry" }, 500);

  scheduleBackground(
    c,
    runAsyncFoodEstimation(c.env, updated.id, {
      description: updated.description,
      meal: (updated.meal as MealType | null) ?? null,
      photoKey: updated.photoKey,
      clarifications,
    }),
  );

  return c.json({ entry: toDto(updated) });
});

/** Retry a failed or stuck meal estimation asynchronously. */
foodRoutes.post("/food/entries/:id/retry", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid entry id" }, 400);

  const db = getDb(c.env.DB);
  const existing = await db.select().from(foodEntries).where(eq(foodEntries.id, id)).get();
  if (!existing) return c.json({ error: "Entry not found" }, 404);

  const prevMeta = (existing.estimationMeta as FoodEstimationMeta | null) ?? {};
  const clarifications = prevMeta.clarifications ?? [];

  const [updated] = await db
    .update(foodEntries)
    .set({
      status: "estimating",
      estimationMeta: { clarifications, followUpQuestions: [], error: null },
    })
    .where(eq(foodEntries.id, id))
    .returning();

  if (!updated) return c.json({ error: "Failed to retry entry" }, 500);

  scheduleBackground(
    c,
    runAsyncFoodEstimation(c.env, updated.id, {
      description: updated.description,
      meal: (updated.meal as MealType | null) ?? null,
      photoKey: updated.photoKey,
      clarifications,
    }),
  );

  return c.json({ entry: toDto(updated) });
});

/** Accept a rough needs_info estimate as-is (marks status="done"). */
foodRoutes.post("/food/entries/:id/accept", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: "Invalid entry id" }, 400);

  const db = getDb(c.env.DB);
  const existing = await db.select().from(foodEntries).where(eq(foodEntries.id, id)).get();
  if (!existing) return c.json({ error: "Entry not found" }, 404);

  const prevMeta = (existing.estimationMeta as FoodEstimationMeta | null) ?? {};
  const [updated] = await db
    .update(foodEntries)
    .set({
      status: "done",
      estimationMeta: { ...prevMeta, followUpQuestions: [], error: null },
    })
    .where(eq(foodEntries.id, id))
    .returning();

  if (!updated) return c.json({ error: "Failed to accept entry" }, 500);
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
 * Return deduplicated past meals filtered to the requested meal category (when provided)
 * and interleaved as a mix of most frequent and most recent for 1-tap re-logging.
 */
foodRoutes.get("/food/presets", async (c) => {
  const mealParam = c.req.query("meal");
  const mealFilter: MealType | null =
    mealParam && (MEAL_TYPES as readonly string[]).includes(mealParam) ? (mealParam as MealType) : null;
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const rawLimit = Number(c.req.query("limit"));
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.round(rawLimit)) : 20;

  const db = getDb(c.env.DB);
  const rows = mealFilter
    ? await db
        .select()
        .from(foodEntries)
        .where(eq(foodEntries.meal, mealFilter))
        .orderBy(desc(foodEntries.eatenAt), desc(foodEntries.id))
        .limit(500)
    : await db
        .select()
        .from(foodEntries)
        .orderBy(desc(foodEntries.eatenAt), desc(foodEntries.id))
        .limit(500);

  const grouped = new Map<string, FoodPresetDto>();
  for (const row of rows) {
    if (row.status === "estimating" || row.status === "error") continue;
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

  // Interleave most frequent and most recent so the top suggestions always show a balanced mix.
  const byFrequent = [...presets].sort(
    (a, b) => b.count - a.count || b.lastEatenAt.localeCompare(a.lastEatenAt),
  );
  const byRecent = [...presets].sort(
    (a, b) => b.lastEatenAt.localeCompare(a.lastEatenAt) || b.count - a.count,
  );

  const mixed: FoodPresetDto[] = [];
  const seen = new Set<string>();
  let fi = 0;
  let ri = 0;
  let pickFrequent = true;

  while (mixed.length < limit && (fi < byFrequent.length || ri < byRecent.length)) {
    const source = pickFrequent ? byFrequent : byRecent;
    let idx = pickFrequent ? fi : ri;
    while (idx < source.length && seen.has(source[idx]!.key)) idx++;
    if (idx < source.length) {
      const item = source[idx]!;
      seen.add(item.key);
      mixed.push(item);
      idx++;
    }
    if (pickFrequent) fi = idx;
    else ri = idx;
    pickFrequent = !pickFrequent;
  }

  return c.json({ presets: mixed } satisfies FoodPresetsResponseDto);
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
