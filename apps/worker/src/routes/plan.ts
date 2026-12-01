import {
  addDays,
  athleteProfileSchema,
  buildPlan,
  goalSchema,
  goalTotals,
  injuryCreateSchema,
  injuryUpdateSchema,
  planRequestSchema,
  weekUpdateSchema,
  workoutCreateSchema,
  workoutUpdateSchema,
  type AthleteProfile,
  type CurrentPlanDto,
  type Goal,
  type InjuryDto,
  type PlanSummary,
  type WeekDto,
  type WorkoutDto,
} from "@trailblazer/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { athleteProfile, goals, plannedWorkouts, plans, planWeeks, trainingInjuries } from "../db/schema";
import type { AppEnv } from "../env";
import { getDb } from "../lib/db";
import { parseBody } from "../lib/validate";

export const ENGINE_VERSION = 1;

export const planRoutes = new Hono<AppEnv>();

async function loadProfile(d1: D1Database): Promise<AthleteProfile | null> {
  const row = await getDb(d1).select().from(athleteProfile).where(eq(athleteProfile.id, 1)).get();
  if (!row) return null;
  const parsed = athleteProfileSchema.safeParse(row.data);
  return parsed.success ? parsed.data : null;
}

export function toWorkoutDto(w: typeof plannedWorkouts.$inferSelect): WorkoutDto {
  return {
    id: w.id,
    date: w.date,
    sport: w.sport as WorkoutDto["sport"],
    type: w.type as WorkoutDto["type"],
    title: w.title,
    durationMin: w.durationMin,
    distanceKm: w.distanceKm,
    verticalM: w.verticalM,
    intensity: w.intensity,
    description: w.description,
    steps: w.steps as WorkoutDto["steps"],
    key: w.key,
    status: w.status,
  };
}

export function toInjuryDto(row: typeof trainingInjuries.$inferSelect): InjuryDto {
  return {
    id: row.id,
    bodyPart: row.bodyPart,
    severity: row.severity,
    status: row.status,
    restrictions: row.restrictions,
    notes: row.notes,
    reportedAt: row.reportedAt,
    resolvedAt: row.resolvedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function listInjuries(d1: D1Database): Promise<InjuryDto[]> {
  const rows = await getDb(d1).select().from(trainingInjuries).orderBy(desc(trainingInjuries.id));
  const statusOrder: Record<InjuryDto["status"], number> = { active: 0, monitoring: 1, resolved: 2 };
  return rows
    .map(toInjuryDto)
    .sort((a, b) => statusOrder[a.status] - statusOrder[b.status] || b.id - a.id);
}

/** Find the plan_weeks row in `planId` whose [weekStart, weekStart+7) contains `date`. */
export async function findWeekForDate(d1: D1Database, planId: number, date: string) {
  const weeks = await getDb(d1)
    .select()
    .from(planWeeks)
    .where(eq(planWeeks.planId, planId))
    .orderBy(asc(planWeeks.weekStart));
  return weeks.find((w) => date >= w.weekStart && date < addDays(w.weekStart, 7)) ?? null;
}

planRoutes.get("/plan/current", async (c) => {
  const db = getDb(c.env.DB);
  const [profile, injuries, plan] = await Promise.all([
    loadProfile(c.env.DB),
    listInjuries(c.env.DB),
    db.select().from(plans).where(eq(plans.status, "active")).orderBy(desc(plans.id)).get(),
  ]);
  if (!plan) return c.json({ plan: null, goal: null, weeks: [], injuries, profile } satisfies CurrentPlanDto);

  const goal = await db.select().from(goals).where(eq(goals.id, plan.goalId)).get();
  const weekRows = await db.select().from(planWeeks).where(eq(planWeeks.planId, plan.id)).orderBy(asc(planWeeks.weekStart));
  const workoutRows = weekRows.length
    ? await db
        .select()
        .from(plannedWorkouts)
        .where(inArray(plannedWorkouts.planWeekId, weekRows.map((w) => w.id)))
        .orderBy(asc(plannedWorkouts.date), asc(plannedWorkouts.id))
    : [];

  const byWeek = new Map<number, WorkoutDto[]>();
  for (const w of workoutRows) {
    const list = byWeek.get(w.planWeekId) ?? [];
    list.push(toWorkoutDto(w));
    byWeek.set(w.planWeekId, list);
  }

  const weeks: WeekDto[] = weekRows.map((w, index) => ({
    id: w.id,
    index,
    weekStart: w.weekStart,
    phase: w.phase as WeekDto["phase"],
    isRecovery: w.isRecovery,
    targetHours: w.targetHours,
    targetVerticalM: w.targetVerticalM,
    targetLongMin: w.targetLongMin,
    sports: w.sports as WeekDto["sports"],
    notes: w.notes ? w.notes.split("\n") : [],
    constraintTag: w.constraintTag ?? null,
    maxHours: w.maxHours ?? null,
    constraintNote: w.constraintNote ?? "",
    workouts: byWeek.get(w.id) ?? [],
  }));

  return c.json({
    plan: { id: plan.id, startDate: plan.startDate, createdAt: plan.createdAt, summary: plan.summary as PlanSummary },
    goal: goal ? toGoalDto(goal) : null,
    weeks,
    injuries,
    profile,
  } satisfies CurrentPlanDto);
});

function toGoalDto(row: typeof goals.$inferSelect): Goal & { id: number } {
  const parsed = goalSchema.safeParse({
    name: row.name,
    eventDate: row.eventDate,
    legs: row.legs,
    targetTimeMin: row.targetTimeMin,
    technicality: row.technicality,
    priority: row.priority,
  });
  if (parsed.success) return { id: row.id, ...parsed.data };
  // Goals saved before multisport legs existed: rebuild a single leg from the totals.
  return {
    id: row.id,
    name: row.name,
    eventDate: row.eventDate,
    legs: [{ sport: row.sport as Goal["legs"][number]["sport"], distanceKm: row.distanceKm, elevationGainM: row.elevationGainM, elevationLossM: row.elevationLossM }],
    targetTimeMin: row.targetTimeMin,
    technicality: row.technicality as Goal["technicality"],
    priority: row.priority,
  };
}

planRoutes.post("/plan", async (c) => {
  const body = await parseBody(c, planRequestSchema);
  if (!body.ok) return body.res;
  const req = body.data;
  if (req.goal.eventDate <= req.startDate) return c.json({ error: "The event must be after the start date." }, 400);

  let built: ReturnType<typeof buildPlan>;
  try {
    built = buildPlan(req);
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "Could not build plan" }, 400);
  }

  const db = getDb(c.env.DB);
  const { goal, profile } = req;

  // 1. Archive the previous plan/goal, save the new goal + profile.
  await db.batch([
    db.update(plans).set({ status: "archived" }).where(eq(plans.status, "active")),
    db.update(goals).set({ active: false }).where(eq(goals.active, true)),
    db
      .insert(athleteProfile)
      .values({ id: 1, data: profile, updatedAt: new Date().toISOString() })
      .onConflictDoUpdate({ target: athleteProfile.id, set: { data: profile, updatedAt: new Date().toISOString() } }),
  ]);
  const goalRow = await db
    .insert(goals)
    .values({
      sport: built.summary.primarySport,
      legs: goal.legs,
      name: goal.name,
      eventDate: goal.eventDate,
      ...goalTotals(goal),
      elevationLossM: goal.legs.length === 1 ? goal.legs[0]!.elevationLossM : null,
      targetTimeMin: goal.targetTimeMin,
      technicality: goal.technicality,
      priority: goal.priority,
    })
    .returning({ id: goals.id })
    .get();
  const planRow = await db
    .insert(plans)
    .values({
      goalId: goalRow.id,
      status: "active",
      startDate: req.startDate,
      request: req,
      summary: built.summary,
      engineVersion: ENGINE_VERSION,
    })
    .returning({ id: plans.id })
    .get();

  // 2. Bulk insert weeks + workouts with json_each: two statements regardless of plan length.
  const weeksJson = JSON.stringify(
    built.weeks.map((w) => ({ ...w, notes: w.notes.join("\n"), isRecovery: w.isRecovery ? 1 : 0 })),
  );
  const workoutsJson = JSON.stringify(
    built.weeks.flatMap((w, i) =>
      (built.workouts[i] ?? []).map((wo) => ({ ...wo, weekStart: w.weekStart, key: wo.key ? 1 : 0 })),
    ),
  );
  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO plan_weeks (plan_id, week_start, phase, is_recovery, target_hours, target_vertical_m, target_long_min, sports, goal_sport_share, notes)
         SELECT ?1, j.value->>'weekStart', j.value->>'phase', j.value->>'isRecovery', j.value->>'targetHours',
                j.value->>'targetVerticalM', j.value->>'targetLongMin', json(j.value->'sports'), j.value->>'goalSportShare', j.value->>'notes'
         FROM json_each(?2) j`,
      ).bind(planRow.id, weeksJson),
      c.env.DB.prepare(
        `INSERT INTO planned_workouts (plan_week_id, date, sport, type, title, duration_min, distance_km, vertical_m, intensity, description, steps, key)
         SELECT pw.id, j.value->>'date', j.value->>'sport', j.value->>'type', j.value->>'title', j.value->>'durationMin',
                j.value->>'distanceKm', j.value->>'verticalM', j.value->>'intensity', j.value->>'description', json(j.value->'steps'), j.value->>'key'
         FROM json_each(?2) j
         JOIN plan_weeks pw ON pw.plan_id = ?1 AND pw.week_start = j.value->>'weekStart'`,
      ).bind(planRow.id, workoutsJson),
    ]);
  } catch (err) {
    await db.delete(plans).where(eq(plans.id, planRow.id));
    throw err;
  }

  return c.json({ id: planRow.id }, 201);
});

planRoutes.delete("/plan/current", async (c) => {
  const db = getDb(c.env.DB);
  await db.batch([
    db.update(plans).set({ status: "archived" }).where(eq(plans.status, "active")),
    db.update(goals).set({ active: false }).where(eq(goals.active, true)),
  ]);
  return c.json({ ok: true });
});

planRoutes.patch("/plan/weeks/:weekId", async (c) => {
  const weekId = Number(c.req.param("weekId"));
  if (!Number.isInteger(weekId)) return c.json({ error: "bad weekId" }, 400);
  const body = await parseBody(c, weekUpdateSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(planWeeks).where(eq(planWeeks.id, weekId)).get();
  if (!existing) return c.json({ error: "not found" }, 404);

  const patch = body.data;
  const set: Partial<typeof planWeeks.$inferInsert> = {};
  if (patch.targetHours !== undefined) set.targetHours = patch.targetHours;
  if (patch.targetVerticalM !== undefined) set.targetVerticalM = patch.targetVerticalM;
  if (patch.targetLongMin !== undefined) set.targetLongMin = patch.targetLongMin;
  if (patch.isRecovery !== undefined) set.isRecovery = patch.isRecovery;
  if (patch.constraintTag !== undefined) set.constraintTag = patch.constraintTag;
  if (patch.maxHours !== undefined) set.maxHours = patch.maxHours;
  if (patch.constraintNote !== undefined) set.constraintNote = patch.constraintNote;
  if (patch.notes !== undefined) set.notes = patch.notes.join("\n");

  if (Object.keys(set).length > 0) {
    await db.update(planWeeks).set(set).where(eq(planWeeks.id, weekId));
  }
  return c.json({ ok: true });
});

planRoutes.post("/plan/weeks/:weekId/workouts", async (c) => {
  const weekId = Number(c.req.param("weekId"));
  if (!Number.isInteger(weekId)) return c.json({ error: "bad weekId" }, 400);
  const body = await parseBody(c, workoutCreateSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const week = await db.select().from(planWeeks).where(eq(planWeeks.id, weekId)).get();
  if (!week) return c.json({ error: "week not found" }, 404);

  const targetWeek = await findWeekForDate(c.env.DB, week.planId, body.data.date);
  if (!targetWeek) {
    return c.json({ error: "Date falls outside the current plan's date range." }, 400);
  }

  const w = body.data;
  const inserted = await db
    .insert(plannedWorkouts)
    .values({
      planWeekId: targetWeek.id,
      date: w.date,
      sport: w.sport,
      type: w.type,
      title: w.title,
      durationMin: w.durationMin,
      distanceKm: w.distanceKm ?? null,
      verticalM: w.verticalM ?? null,
      intensity: w.intensity ?? null,
      description: w.description,
      steps: w.steps,
      key: w.key,
      status: w.status ?? "planned",
    })
    .returning()
    .get();

  return c.json(toWorkoutDto(inserted), 201);
});

planRoutes.patch("/workouts/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
  const body = await parseBody(c, workoutUpdateSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(plannedWorkouts).where(eq(plannedWorkouts.id, id)).get();
  if (!existing) return c.json({ error: "not found" }, 404);

  const patch = body.data;
  const set: Partial<typeof plannedWorkouts.$inferInsert> = {};

  if (patch.date !== undefined && patch.date !== existing.date) {
    const currentWeek = await db.select().from(planWeeks).where(eq(planWeeks.id, existing.planWeekId)).get();
    if (!currentWeek) return c.json({ error: "week not found" }, 404);
    const targetWeek = await findWeekForDate(c.env.DB, currentWeek.planId, patch.date);
    if (!targetWeek) {
      return c.json({ error: "Date falls outside the current plan's date range." }, 400);
    }
    set.date = patch.date;
    set.planWeekId = targetWeek.id;
  }

  if (patch.sport !== undefined) set.sport = patch.sport;
  if (patch.type !== undefined) set.type = patch.type;
  if (patch.title !== undefined) set.title = patch.title;
  if (patch.durationMin !== undefined) set.durationMin = patch.durationMin;
  if (patch.distanceKm !== undefined) set.distanceKm = patch.distanceKm;
  if (patch.verticalM !== undefined) set.verticalM = patch.verticalM;
  if (patch.intensity !== undefined) set.intensity = patch.intensity;
  if (patch.description !== undefined) set.description = patch.description;
  if (patch.steps !== undefined) set.steps = patch.steps;
  if (patch.key !== undefined) set.key = patch.key;
  if (patch.status !== undefined) set.status = patch.status;

  if (Object.keys(set).length === 0) {
    return c.json(toWorkoutDto(existing));
  }

  const updated = await db
    .update(plannedWorkouts)
    .set(set)
    .where(eq(plannedWorkouts.id, id))
    .returning()
    .get();
  if (!updated) return c.json({ error: "not found" }, 404);
  return c.json(toWorkoutDto(updated));
});

planRoutes.delete("/workouts/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
  const db = getDb(c.env.DB);
  const deleted = await db
    .delete(plannedWorkouts)
    .where(eq(plannedWorkouts.id, id))
    .returning({ id: plannedWorkouts.id })
    .get();
  if (!deleted) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Training injuries / niggles
// ---------------------------------------------------------------------------

planRoutes.get("/injuries", async (c) => {
  const injuries = await listInjuries(c.env.DB);
  return c.json({ injuries });
});

planRoutes.post("/injuries", async (c) => {
  const body = await parseBody(c, injuryCreateSchema);
  if (!body.ok) return body.res;
  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const data = body.data;
  const inserted = await getDb(c.env.DB)
    .insert(trainingInjuries)
    .values({
      bodyPart: data.bodyPart,
      severity: data.severity,
      status: data.status,
      restrictions: data.restrictions,
      notes: data.notes,
      reportedAt: data.reportedAt ?? today,
      resolvedAt: data.status === "resolved" ? today : null,
      updatedAt: now,
    })
    .returning()
    .get();
  return c.json(toInjuryDto(inserted), 201);
});

planRoutes.patch("/injuries/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
  const body = await parseBody(c, injuryUpdateSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const existing = await db.select().from(trainingInjuries).where(eq(trainingInjuries.id, id)).get();
  if (!existing) return c.json({ error: "not found" }, 404);

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  const patch = body.data;
  const set: Partial<typeof trainingInjuries.$inferInsert> = { updatedAt: now };

  if (patch.bodyPart !== undefined) set.bodyPart = patch.bodyPart;
  if (patch.severity !== undefined) set.severity = patch.severity;
  if (patch.restrictions !== undefined) set.restrictions = patch.restrictions;
  if (patch.notes !== undefined) set.notes = patch.notes;
  if (patch.reportedAt !== undefined) set.reportedAt = patch.reportedAt;
  if (patch.status !== undefined) {
    set.status = patch.status;
    if (patch.status === "resolved" && existing.status !== "resolved") {
      set.resolvedAt = today;
    } else if (patch.status !== "resolved") {
      set.resolvedAt = null;
    }
  }

  const updated = await db
    .update(trainingInjuries)
    .set(set)
    .where(and(eq(trainingInjuries.id, id)))
    .returning()
    .get();
  if (!updated) return c.json({ error: "not found" }, 404);
  return c.json(toInjuryDto(updated));
});

planRoutes.delete("/injuries/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
  const deleted = await getDb(c.env.DB)
    .delete(trainingInjuries)
    .where(eq(trainingInjuries.id, id))
    .returning({ id: trainingInjuries.id })
    .get();
  if (!deleted) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true });
});
