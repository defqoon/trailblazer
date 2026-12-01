import {
  addDays,
  athleteProfileSchema,
  planChangeSetSchema,
  SPORTS,
  WORKOUT_TYPES,
  type CoachThreadContext,
  type PlanChangeSet,
} from "@trailblazer/shared";
import { asc, desc, eq, gte, inArray } from "drizzle-orm";
import {
  activities,
  athleteProfile,
  dailyMetrics,
  goals,
  plannedWorkouts,
  plans,
  planWeeks,
  trainingInjuries,
} from "../db/schema";
import type { Env } from "../env";
import { getDb } from "./db";
import {
  AiNotConfiguredError,
  DEFAULT_GEMINI_MODEL,
  FALLBACK_GEMINI_MODEL,
  GeminiApiError,
  type AiTokenUsage,
} from "./foodAi";

export interface CoachHistoryTurn {
  role: "user" | "assistant";
  text: string;
}

export interface CoachReplyResult {
  provider: "gemini";
  model: string;
  reply: string;
  proposal: PlanChangeSet | null;
  usage: AiTokenUsage;
}

export interface CoachContextBundle {
  planId: number | null;
  contextText: string;
}

/**
 * Assemble a compact, high-signal snapshot of the athlete's active plan,
 * upcoming weeks, active injuries, recent Strava/manual activities, and health metrics.
 */
export async function buildCoachContext(
  d1: D1Database,
  focus?: CoachThreadContext | null,
  today = new Date().toISOString().slice(0, 10),
): Promise<CoachContextBundle> {
  const db = getDb(d1);
  const fourteenDaysAgo = addDays(today, -14);
  const sevenDaysAgo = addDays(today, -7);

  const [profileRow, planRow, injuryRows, recentActivities, recentMetrics] = await Promise.all([
    db.select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get(),
    db.select().from(plans).where(eq(plans.status, "active")).orderBy(desc(plans.id)).get(),
    db.select().from(trainingInjuries).orderBy(desc(trainingInjuries.id)),
    db
      .select()
      .from(activities)
      .where(gte(activities.startTime, fourteenDaysAgo))
      .orderBy(desc(activities.startTime))
      .limit(20),
    db
      .select()
      .from(dailyMetrics)
      .where(gte(dailyMetrics.date, sevenDaysAgo))
      .orderBy(desc(dailyMetrics.date))
      .limit(7),
  ]);

  const sections: string[] = [`Today's date: ${today}`];

  if (profileRow) {
    const parsed = athleteProfileSchema.safeParse(profileRow.data);
    if (parsed.success) {
      const p = parsed.data;
      sections.push(
        `Athlete profile: age ${p.age}, ${p.experience}, ${p.weightKg} kg, maxWeeklyHours=${p.availability.maxWeeklyHours}h, maxWeekdayMin=${p.availability.maxWeekdayMin}m, availableDays=${p.availability.days.join(",")}, longDay=${p.availability.longDay}, sports=[${p.sports.map((s) => `${s.sport}(${s.from}..${s.to})`).join(", ")}], strengthAccess=${p.workouts.strengthAccess}${p.injuries ? `, profileInjuryNotes="${p.injuries}"` : ""}`,
      );
    }
  }

  if (injuryRows.length > 0) {
    const active = injuryRows.filter((i) => i.status !== "resolved");
    const resolved = injuryRows.filter((i) => i.status === "resolved").slice(0, 3);
    const lines = [
      ...active.map(
        (i) =>
          `- [injuryId=${i.id}] ${i.bodyPart} (${i.severity}, ${i.status}, reported ${i.reportedAt})${i.restrictions ? ` — restrictions: ${i.restrictions}` : ""}${i.notes ? ` — notes: ${i.notes}` : ""}`,
      ),
      ...resolved.map(
        (i) =>
          `- [injuryId=${i.id}] ${i.bodyPart} (resolved ${i.resolvedAt ?? ""})${i.notes ? ` — ${i.notes}` : ""}`,
      ),
    ];
    sections.push(`Tracked injuries / niggles:\n${lines.join("\n")}`);
  } else {
    sections.push("Tracked injuries / niggles: none currently logged.");
  }

  let planId: number | null = null;

  if (planRow) {
    planId = planRow.id;
    const goal = await db.select().from(goals).where(eq(goals.id, planRow.goalId)).get();
    if (goal) {
      sections.push(
        `Active goal: "${goal.name}" on ${goal.eventDate} (${goal.distanceKm} km, ${goal.elevationGainM} m D+, sport=${goal.sport}, priority=${goal.priority})`,
      );
    }

    const weeks = await db
      .select()
      .from(planWeeks)
      .where(eq(planWeeks.planId, planRow.id))
      .orderBy(asc(planWeeks.weekStart));

    if (weeks.length > 0) {
      const firstStart = weeks[0]!.weekStart;
      const lastEnd = addDays(weeks[weeks.length - 1]!.weekStart, 6);
      sections.push(`Plan date range: ${firstStart} to ${lastEnd} (${weeks.length} weeks total)`);

      let curIdx = weeks.findIndex((w) => today >= w.weekStart && today < addDays(w.weekStart, 7));
      if (curIdx < 0) curIdx = today < firstStart ? 0 : weeks.length - 1;

      const selectedIndices = new Set<number>();
      for (let i = Math.max(0, curIdx - 1); i <= Math.min(weeks.length - 1, curIdx + 4); i++) {
        selectedIndices.add(i);
      }
      if (focus?.weekStart) {
        const fi = weeks.findIndex((w) => w.weekStart === focus.weekStart);
        if (fi >= 0) {
          selectedIndices.add(fi);
          if (fi + 1 < weeks.length) selectedIndices.add(fi + 1);
        }
      }

      const windowWeeks = [...selectedIndices].sort((a, b) => a - b).map((i) => ({ idx: i, w: weeks[i]! }));
      const windowWeekIds = windowWeeks.map((x) => x.w.id);

      const workoutRows = windowWeekIds.length
        ? await db
            .select()
            .from(plannedWorkouts)
            .where(inArray(plannedWorkouts.planWeekId, windowWeekIds))
            .orderBy(asc(plannedWorkouts.date), asc(plannedWorkouts.id))
        : [];
      const byWeek = new Map<number, typeof workoutRows>();
      for (const wo of workoutRows) {
        const list = byWeek.get(wo.planWeekId) ?? [];
        list.push(wo);
        byWeek.set(wo.planWeekId, list);
      }

      const weekLines = windowWeeks.map(({ idx, w }) => {
        const header = `Week ${idx + 1} (weekStart=${w.weekStart}, phase=${w.phase}, target=${w.targetHours}h / ${Math.round(w.targetVerticalM)}m D+, recovery=${w.isRecovery}${w.constraintTag ? `, constraint=${w.constraintTag}` : ""}${w.maxHours != null ? `, maxHours=${w.maxHours}h` : ""}${w.constraintNote ? `, note="${w.constraintNote}"` : ""})`;
        const wos = byWeek.get(w.id) ?? [];
        const woLines = wos.length
          ? wos
              .map(
                (wo) =>
                  `  - [workoutId=${wo.id}] ${wo.date} | ${wo.sport} | ${wo.type} | "${wo.title}" | ${wo.durationMin}m${wo.verticalM ? ` | ${wo.verticalM}m D+` : ""}${wo.intensity ? ` | ${wo.intensity}` : ""} | status=${wo.status}${wo.key ? " | KEY" : ""}`,
              )
              .join("\n")
          : "  (no workouts scheduled)";
        return `${header}\n${woLines}`;
      });
      sections.push(`Upcoming & nearby plan weeks:\n${weekLines.join("\n")}`);
    }
  } else {
    sections.push("Active plan: none yet.");
  }

  if (focus?.weekStart || focus?.workoutId || focus?.injuryId) {
    const focusParts = [];
    if (focus.weekStart) focusParts.push(`weekStart=${focus.weekStart}`);
    if (focus.workoutId) focusParts.push(`workoutId=${focus.workoutId}`);
    if (focus.injuryId) focusParts.push(`injuryId=${focus.injuryId}`);
    sections.push(`User opened this conversation focused on: ${focusParts.join(", ")}`);
  }

  if (recentActivities.length > 0) {
    const actLines = recentActivities.slice(0, 12).map((a) => {
      const min = Math.round(a.movingTimeS / 60);
      const km = Math.round((a.distanceM / 1000) * 10) / 10;
      const vert = Math.round(a.elevationGainM);
      return `- ${a.startTime.slice(0, 10)}: ${a.sport} "${a.name}" ${min}m, ${km}km, ${vert}m D+${a.avgHr ? `, avgHR ${Math.round(a.avgHr)}` : ""}`;
    });
    sections.push(`Recent completed activities (last 14d):\n${actLines.join("\n")}`);
  }

  if (recentMetrics.length > 0) {
    const mLines = recentMetrics.map((m) => {
      const parts = [m.date];
      if (m.restingHr != null) parts.push(`RHR ${m.restingHr}`);
      if (m.hrv != null) parts.push(`HRV ${m.hrv}`);
      if (m.sleepMin != null) parts.push(`sleep ${Math.round((m.sleepMin / 60) * 10) / 10}h`);
      if (m.steps != null) parts.push(`${m.steps} steps`);
      return `- ${parts.join(" · ")}`;
    });
    sections.push(`Recent daily health metrics (last 7d):\n${mLines.join("\n")}`);
  }

  return { planId, contextText: sections.join("\n\n") };
}

function buildSystemPrompt(): string {
  return `You are Trailblazer Coach — an experienced, pragmatic trail & mountain endurance coach helping an athlete adapt their training plan to real life (busy weeks, travel, fatigue, emerging niggles/injuries, and changing schedules).

Rules & Coaching Philosophy:
1. Be concise, warm, direct, and actionable. No fluff or generic lectures.
2. When the user's request is clear enough to make concrete adjustments (e.g. "next week I'm busy, cap me at 4h" or "left knee hurts on downhills, swap Sunday's trail run for cycling"), explain your reasoning in \`reply\` AND return a structured \`proposal\` with the exact changes.
3. When key details are missing (e.g. "my leg hurts" without saying where or how bad), ask 1-2 short clarifying questions in \`reply\` and set \`proposal\` to null.
4. Never modify past or already-completed workouts (status="done") unless the athlete explicitly asks.
5. For injuries/niggles:
   - Log or update the injury via \`upsert_injury\` (with realistic restrictions like "Avoid steep downhill and high-impact running"), or \`resolve_injury\` when they report it's healed.
   - Protect the injured area: reduce impact/vertical/downhill, substitute low-impact cross-training from the athlete's available sports (bike, swim, hike, strength/mobility), and ease the ramp-back in the following week if needed.
   - Never diagnose medically; if pain is sharp, worsening, swollen, or severe, advise seeing a physiotherapist or sports doctor.
6. For busy/travel weeks:
   - Use \`update_week\` to tag the week (\`constraintTag: "busy" | "travel" | "recovery" | "injury"\`), set \`maxHours\`, \`constraintNote\`, and adjusted \`targetHours\` / \`targetVerticalM\`.
   - Edit, reschedule, or remove workouts so the week fits cleanly within the athlete's cap while preserving aerobic maintenance or 1 key stimulus.
   - Consider whether the following week should ease back in rather than jumping straight to peak volume.
7. Only use exact \`workoutId\`, \`weekStart\`, and \`injuryId\` values from the provided athlete context. All dates must be YYYY-MM-DD inside the active plan's date range.
8. Valid \`sport\` values: ${SPORTS.join(", ")}. Valid workout \`type\` values: ${WORKOUT_TYPES.join(", ")}.`;
}

const COACH_RESPONSE_SCHEMA = {
  type: "OBJECT",
  required: ["reply"],
  properties: {
    reply: { type: "STRING" },
    proposal: {
      type: "OBJECT",
      nullable: true,
      required: ["summary", "ops"],
      properties: {
        summary: { type: "STRING" },
        ops: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            required: ["op"],
            properties: {
              op: {
                type: "STRING",
                enum: [
                  "update_workout",
                  "create_workout",
                  "delete_workout",
                  "update_week",
                  "upsert_injury",
                  "resolve_injury",
                ],
              },
              workoutId: { type: "INTEGER", nullable: true },
              weekStart: { type: "STRING", nullable: true },
              injuryId: { type: "INTEGER", nullable: true },
              reason: { type: "STRING", nullable: true },
              bodyPart: { type: "STRING", nullable: true },
              severity: { type: "STRING", enum: ["niggle", "mild", "moderate", "severe"], nullable: true },
              status: { type: "STRING", enum: ["active", "monitoring", "resolved"], nullable: true },
              restrictions: { type: "STRING", nullable: true },
              notes: { type: "STRING", nullable: true },
              patch: {
                type: "OBJECT",
                nullable: true,
                properties: {
                  date: { type: "STRING", nullable: true },
                  sport: { type: "STRING", enum: [...SPORTS], nullable: true },
                  type: { type: "STRING", enum: [...WORKOUT_TYPES], nullable: true },
                  title: { type: "STRING", nullable: true },
                  durationMin: { type: "NUMBER", nullable: true },
                  distanceKm: { type: "NUMBER", nullable: true },
                  verticalM: { type: "NUMBER", nullable: true },
                  intensity: { type: "STRING", nullable: true },
                  description: { type: "STRING", nullable: true },
                  key: { type: "BOOLEAN", nullable: true },
                  status: { type: "STRING", enum: ["planned", "done", "partial", "skipped"], nullable: true },
                  targetHours: { type: "NUMBER", nullable: true },
                  targetVerticalM: { type: "NUMBER", nullable: true },
                  targetLongMin: { type: "NUMBER", nullable: true },
                  isRecovery: { type: "BOOLEAN", nullable: true },
                  constraintTag: {
                    type: "STRING",
                    enum: ["busy", "travel", "recovery", "injury", "race"],
                    nullable: true,
                  },
                  maxHours: { type: "NUMBER", nullable: true },
                  constraintNote: { type: "STRING", nullable: true },
                },
              },
              workout: {
                type: "OBJECT",
                nullable: true,
                properties: {
                  date: { type: "STRING" },
                  sport: { type: "STRING", enum: [...SPORTS] },
                  type: { type: "STRING", enum: [...WORKOUT_TYPES] },
                  title: { type: "STRING" },
                  durationMin: { type: "NUMBER" },
                  distanceKm: { type: "NUMBER", nullable: true },
                  verticalM: { type: "NUMBER", nullable: true },
                  intensity: { type: "STRING", nullable: true },
                  description: { type: "STRING" },
                  key: { type: "BOOLEAN" },
                },
              },
            },
          },
        },
      },
    },
  },
};

function stripNullish<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== null && v !== undefined) out[k] = v;
  }
  return out;
}

function normalizeProposal(raw: unknown): PlanChangeSet | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawOps = Array.isArray(obj.ops) ? obj.ops : [];
  if (rawOps.length === 0) return null;

  const cleanedOps: unknown[] = [];
  for (const item of rawOps) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const op = o.op;
    if (op === "update_workout" && o.workoutId && o.patch && typeof o.patch === "object") {
      cleanedOps.push({
        op,
        workoutId: Number(o.workoutId),
        patch: stripNullish(o.patch as Record<string, unknown>),
        ...(typeof o.reason === "string" && o.reason.trim() ? { reason: o.reason.trim() } : {}),
      });
    } else if (op === "create_workout" && o.workout && typeof o.workout === "object") {
      const w = o.workout as Record<string, unknown>;
      cleanedOps.push({
        op,
        workout: {
          date: w.date,
          sport: w.sport,
          type: w.type,
          title: w.title,
          durationMin: Number(w.durationMin),
          distanceKm: w.distanceKm ?? null,
          verticalM: w.verticalM ?? null,
          intensity: w.intensity ?? null,
          description: typeof w.description === "string" ? w.description : "",
          steps: [],
          key: Boolean(w.key),
        },
        ...(typeof o.reason === "string" && o.reason.trim() ? { reason: o.reason.trim() } : {}),
      });
    } else if (op === "delete_workout" && o.workoutId) {
      cleanedOps.push({
        op,
        workoutId: Number(o.workoutId),
        ...(typeof o.reason === "string" && o.reason.trim() ? { reason: o.reason.trim() } : {}),
      });
    } else if (op === "update_week" && typeof o.weekStart === "string" && o.patch && typeof o.patch === "object") {
      const p = o.patch as Record<string, unknown>;
      const patchOut: Record<string, unknown> = {};
      for (const key of [
        "targetHours",
        "targetVerticalM",
        "targetLongMin",
        "isRecovery",
        "constraintTag",
        "maxHours",
        "constraintNote",
      ]) {
        if (p[key] !== undefined && p[key] !== null) patchOut[key] = p[key];
      }
      cleanedOps.push({
        op,
        weekStart: o.weekStart,
        patch: patchOut,
        ...(typeof o.reason === "string" && o.reason.trim() ? { reason: o.reason.trim() } : {}),
      });
    } else if (op === "upsert_injury" && typeof o.bodyPart === "string") {
      cleanedOps.push({
        op,
        ...(o.injuryId ? { injuryId: Number(o.injuryId) } : {}),
        bodyPart: o.bodyPart,
        severity: o.severity ?? "niggle",
        status: o.status ?? "active",
        restrictions: typeof o.restrictions === "string" ? o.restrictions : "",
        notes: typeof o.notes === "string" ? o.notes : "",
      });
    } else if (op === "resolve_injury" && o.injuryId) {
      cleanedOps.push({
        op,
        injuryId: Number(o.injuryId),
        ...(typeof o.notes === "string" && o.notes.trim() ? { notes: o.notes.trim() } : {}),
      });
    }
  }

  if (cleanedOps.length === 0) return null;
  const parsed = planChangeSetSchema.safeParse({
    summary: typeof obj.summary === "string" && obj.summary.trim() ? obj.summary.trim() : "Proposed plan adjustments",
    ops: cleanedOps,
  });
  return parsed.success ? parsed.data : null;
}

async function callGeminiCoach(
  apiKey: string,
  model: string,
  contextText: string,
  history: CoachHistoryTurn[],
  userMessage: string,
  fetchFn: typeof fetch,
): Promise<CoachReplyResult> {
  const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [
    {
      role: "user",
      parts: [{ text: `Here is my current training context:\n\n${contextText}` }],
    },
    {
      role: "model",
      parts: [{ text: "Got it — I have your current plan, injuries, activities, and health metrics loaded. How can I help?" }],
    },
  ];

  for (const turn of history.slice(-16)) {
    contents.push({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.text }],
    });
  }
  contents.push({ role: "user", parts: [{ text: userMessage }] });

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const res = await fetchFn(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-goog-api-key": apiKey,
    },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      system_instruction: { parts: [{ text: buildSystemPrompt() }] },
      contents,
      generationConfig: {
        temperature: 0.35,
        maxOutputTokens: 2500,
        thinkingConfig: { thinkingLevel: "low" },
        responseMimeType: "application/json",
        responseSchema: COACH_RESPONSE_SCHEMA,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new GeminiApiError(res.status, `Gemini API error (${res.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
  };
  const jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!jsonText) throw new Error("Gemini returned an empty coach response");
  const parsed = JSON.parse(jsonText) as { reply?: unknown; proposal?: unknown };
  const reply = typeof parsed.reply === "string" && parsed.reply.trim() ? parsed.reply.trim() : "Let me know how you'd like to adjust the plan.";

  return {
    provider: "gemini",
    model,
    reply,
    proposal: normalizeProposal(parsed.proposal),
    usage: {
      promptTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    },
  };
}

export async function generateCoachReply(
  env: Pick<Env, "GEMINI_API_KEY" | "GEMINI_MODEL">,
  input: { contextText: string; history: CoachHistoryTurn[]; userMessage: string },
  fetchFn: typeof fetch = fetch,
): Promise<CoachReplyResult> {
  if (!env.GEMINI_API_KEY) throw new AiNotConfiguredError();
  const primaryModel = env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  try {
    return await callGeminiCoach(
      env.GEMINI_API_KEY,
      primaryModel,
      input.contextText,
      input.history,
      input.userMessage,
      fetchFn,
    );
  } catch (err) {
    if (err instanceof GeminiApiError && (err.status === 429 || err.status === 503) && primaryModel !== FALLBACK_GEMINI_MODEL) {
      return await callGeminiCoach(
        env.GEMINI_API_KEY,
        FALLBACK_GEMINI_MODEL,
        input.contextText,
        input.history,
        input.userMessage,
        fetchFn,
      );
    }
    throw err;
  }
}
