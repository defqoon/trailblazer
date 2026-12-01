import type { AiUsageDto } from "@trailblazer/shared";
import { gte } from "drizzle-orm";
import { aiUsageLog } from "../db/schema";
import { getDb } from "./db";

/** YYYY-MM-DD in America/Los_Angeles (matches Google AI Studio midnight PT daily quota reset). */
export function pacificIsoDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const y = parts.find((p) => p.type === "year")?.value ?? now.toISOString().slice(0, 4);
  const m = parts.find((p) => p.type === "month")?.value ?? now.toISOString().slice(5, 7);
  const d = parts.find((p) => p.type === "day")?.value ?? now.toISOString().slice(8, 10);
  return `${y}-${m}-${d}`;
}

export interface RecordAiUsageInput {
  operation: "food_estimate" | "food_transcribe" | "coach_chat";
  model: string;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  status: "ok" | "rate_limited" | "error";
}

export async function recordAiUsage(d1: D1Database, entry: RecordAiUsageInput): Promise<void> {
  try {
    await getDb(d1)
      .insert(aiUsageLog)
      .values({
        ptDate: pacificIsoDate(),
        operation: entry.operation,
        model: entry.model,
        promptTokens: Math.max(0, Math.round(entry.promptTokens ?? 0)),
        outputTokens: Math.max(0, Math.round(entry.outputTokens ?? 0)),
        totalTokens: Math.max(0, Math.round(entry.totalTokens ?? 0)),
        status: entry.status,
      });
  } catch {
    /* logging must never fail the user's request */
  }
}

export async function getAiUsageSummary(d1: D1Database, model: string, now = new Date()): Promise<AiUsageDto> {
  const ptDate = pacificIsoDate(now);
  const sevenDaysAgoPt = pacificIsoDate(new Date(now.getTime() - 6 * 86_400_000));

  const rows = await getDb(d1)
    .select()
    .from(aiUsageLog)
    .where(gte(aiUsageLog.ptDate, sevenDaysAgoPt));

  let todayRequests = 0;
  let todayOk = 0;
  let todayRateLimited = 0;
  let todayErrors = 0;
  let todayTokens = 0;
  let weekRequests = 0;
  let weekTokens = 0;

  for (const r of rows) {
    weekRequests += 1;
    weekTokens += r.totalTokens;
    if (r.ptDate === ptDate) {
      todayRequests += 1;
      todayTokens += r.totalTokens;
      if (r.status === "ok") todayOk += 1;
      else if (r.status === "rate_limited") todayRateLimited += 1;
      else todayErrors += 1;
    }
  }

  return {
    model,
    ptDate,
    today: {
      requests: todayRequests,
      okRequests: todayOk,
      rateLimited: todayRateLimited,
      errors: todayErrors,
      totalTokens: todayTokens,
    },
    last7Days: {
      requests: weekRequests,
      totalTokens: weekTokens,
    },
  };
}
