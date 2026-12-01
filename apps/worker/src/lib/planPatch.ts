import {
  addDays,
  SPORT_LABELS,
  type PlanChangeOp,
  type PlanChangeSet,
  type ProposalDiffItemDto,
  type Sport,
} from "@trailblazer/shared";
import { asc, eq, inArray } from "drizzle-orm";
import { plannedWorkouts, planWeeks, trainingInjuries } from "../db/schema";
import { getDb } from "./db";

function fmtMin(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

function fmtWorkoutLine(w: {
  date: string;
  sport: string;
  title: string;
  durationMin: number;
  verticalM: number | null;
  intensity: string | null;
  status?: string;
}): string {
  const parts = [
    w.date,
    SPORT_LABELS[w.sport as Sport] ?? w.sport,
    w.title,
    fmtMin(w.durationMin),
  ];
  if (w.verticalM) parts.push(`${Math.round(w.verticalM)} m D+`);
  if (w.intensity) parts.push(w.intensity);
  if (w.status && w.status !== "planned") parts.push(`(${w.status})`);
  return parts.join(" · ");
}

function fmtWeekLine(w: {
  targetHours: number;
  targetVerticalM: number;
  isRecovery: boolean;
  constraintTag: string | null;
  maxHours: number | null;
  constraintNote: string;
}): string {
  const parts = [`${w.targetHours}h`, `${Math.round(w.targetVerticalM)} m D+`];
  if (w.isRecovery) parts.push("recovery");
  if (w.constraintTag) parts.push(w.constraintTag);
  if (w.maxHours != null) parts.push(`max ${w.maxHours}h`);
  if (w.constraintNote) parts.push(`"${w.constraintNote}"`);
  return parts.join(" · ");
}

/**
 * Filter out operations referencing missing rows or out-of-range dates,
 * and build human-readable before/after preview items for the UI diff card.
 */
export async function sanitizeAndPreviewChangeSet(
  d1: D1Database,
  planId: number,
  changeSet: PlanChangeSet,
): Promise<{ sanitized: PlanChangeSet; preview: ProposalDiffItemDto[] }> {
  const db = getDb(d1);
  const weeks = await db
    .select()
    .from(planWeeks)
    .where(eq(planWeeks.planId, planId))
    .orderBy(asc(planWeeks.weekStart));
  const weekByStart = new Map(weeks.map((w) => [w.weekStart, w]));
  const weekIds = weeks.map((w) => w.id);

  const workouts = weekIds.length
    ? await db
        .select()
        .from(plannedWorkouts)
        .where(inArray(plannedWorkouts.planWeekId, weekIds))
    : [];
  const workoutById = new Map(workouts.map((w) => [w.id, w]));

  const injuries = await db.select().from(trainingInjuries);
  const injuryById = new Map(injuries.map((i) => [i.id, i]));

  const findWeekFor = (date: string) =>
    weeks.find((w) => date >= w.weekStart && date < addDays(w.weekStart, 7)) ?? null;

  const validOps: PlanChangeOp[] = [];
  const preview: ProposalDiffItemDto[] = [];

  for (const op of changeSet.ops) {
    switch (op.op) {
      case "update_workout": {
        const existing = workoutById.get(op.workoutId);
        if (!existing) continue;
        if (op.patch.date && !findWeekFor(op.patch.date)) continue;
        const after = {
          date: op.patch.date ?? existing.date,
          sport: op.patch.sport ?? existing.sport,
          title: op.patch.title ?? existing.title,
          durationMin: op.patch.durationMin ?? existing.durationMin,
          verticalM: op.patch.verticalM !== undefined ? op.patch.verticalM : existing.verticalM,
          intensity: op.patch.intensity !== undefined ? op.patch.intensity : existing.intensity,
          status: op.patch.status ?? existing.status,
        };
        validOps.push(op);
        preview.push({
          kind: "update_workout",
          title: `Edit workout: ${existing.title}`,
          subtitle: existing.date !== after.date ? `${existing.date} → ${after.date}` : existing.date,
          before: fmtWorkoutLine(existing),
          after: fmtWorkoutLine(after),
          reason: op.reason,
        });
        break;
      }

      case "create_workout": {
        if (!findWeekFor(op.workout.date)) continue;
        validOps.push(op);
        preview.push({
          kind: "create_workout",
          title: `Add workout: ${op.workout.title}`,
          subtitle: op.workout.date,
          before: null,
          after: fmtWorkoutLine({
            date: op.workout.date,
            sport: op.workout.sport,
            title: op.workout.title,
            durationMin: op.workout.durationMin,
            verticalM: op.workout.verticalM ?? null,
            intensity: op.workout.intensity ?? null,
          }),
          reason: op.reason,
        });
        break;
      }

      case "delete_workout": {
        const existing = workoutById.get(op.workoutId);
        if (!existing) continue;
        validOps.push(op);
        preview.push({
          kind: "delete_workout",
          title: `Remove workout: ${existing.title}`,
          subtitle: existing.date,
          before: fmtWorkoutLine(existing),
          after: "Rest / removed",
          reason: op.reason,
        });
        break;
      }

      case "update_week": {
        const existing = weekByStart.get(op.weekStart);
        if (!existing) continue;
        const after = {
          targetHours: op.patch.targetHours ?? existing.targetHours,
          targetVerticalM: op.patch.targetVerticalM ?? existing.targetVerticalM,
          isRecovery: op.patch.isRecovery ?? existing.isRecovery,
          constraintTag:
            op.patch.constraintTag !== undefined ? op.patch.constraintTag : existing.constraintTag,
          maxHours: op.patch.maxHours !== undefined ? op.patch.maxHours : existing.maxHours,
          constraintNote: op.patch.constraintNote ?? existing.constraintNote,
        };
        validOps.push(op);
        preview.push({
          kind: "update_week",
          title: `Update week of ${existing.weekStart}`,
          before: fmtWeekLine(existing),
          after: fmtWeekLine(after),
          reason: op.reason,
        });
        break;
      }

      case "upsert_injury": {
        const existing = op.injuryId ? injuryById.get(op.injuryId) : undefined;
        validOps.push(op);
        preview.push({
          kind: "upsert_injury",
          title: existing ? `Update injury: ${op.bodyPart}` : `Log injury: ${op.bodyPart}`,
          before: existing
            ? `${existing.severity} · ${existing.status}${existing.restrictions ? ` · ${existing.restrictions}` : ""}`
            : null,
          after: `${op.severity} · ${op.status}${op.restrictions ? ` · ${op.restrictions}` : ""}`,
        });
        break;
      }

      case "resolve_injury": {
        const existing = injuryById.get(op.injuryId);
        if (!existing) continue;
        validOps.push(op);
        preview.push({
          kind: "resolve_injury",
          title: `Resolve injury: ${existing.bodyPart}`,
          before: `${existing.severity} · ${existing.status}`,
          after: "resolved",
          reason: op.notes,
        });
        break;
      }
    }
  }

  return {
    sanitized: { summary: changeSet.summary, ops: validOps },
    preview,
  };
}

/**
 * Apply a sanitized PlanChangeSet to the active plan & injuries tables in D1.
 */
export async function applyPlanChangeSet(
  d1: D1Database,
  planId: number,
  changeSet: PlanChangeSet,
): Promise<{ appliedCount: number }> {
  const db = getDb(d1);
  const weeks = await db
    .select()
    .from(planWeeks)
    .where(eq(planWeeks.planId, planId))
    .orderBy(asc(planWeeks.weekStart));
  const weekByStart = new Map(weeks.map((w) => [w.weekStart, w]));
  const weekIds = new Set(weeks.map((w) => w.id));

  const findWeekFor = (date: string) =>
    weeks.find((w) => date >= w.weekStart && date < addDays(w.weekStart, 7)) ?? null;

  const now = new Date().toISOString();
  const today = now.slice(0, 10);
  let appliedCount = 0;

  for (const op of changeSet.ops) {
    switch (op.op) {
      case "update_workout": {
        const existing = await db
          .select()
          .from(plannedWorkouts)
          .where(eq(plannedWorkouts.id, op.workoutId))
          .get();
        if (!existing || !weekIds.has(existing.planWeekId)) continue;

        const set: Partial<typeof plannedWorkouts.$inferInsert> = {};
        if (op.patch.date !== undefined && op.patch.date !== existing.date) {
          const targetWeek = findWeekFor(op.patch.date);
          if (!targetWeek) continue;
          set.date = op.patch.date;
          set.planWeekId = targetWeek.id;
        }
        if (op.patch.sport !== undefined) set.sport = op.patch.sport;
        if (op.patch.type !== undefined) set.type = op.patch.type;
        if (op.patch.title !== undefined) set.title = op.patch.title;
        if (op.patch.durationMin !== undefined) set.durationMin = op.patch.durationMin;
        if (op.patch.distanceKm !== undefined) set.distanceKm = op.patch.distanceKm;
        if (op.patch.verticalM !== undefined) set.verticalM = op.patch.verticalM;
        if (op.patch.intensity !== undefined) set.intensity = op.patch.intensity;
        if (op.patch.description !== undefined) set.description = op.patch.description;
        if (op.patch.steps !== undefined) set.steps = op.patch.steps;
        if (op.patch.key !== undefined) set.key = op.patch.key;
        if (op.patch.status !== undefined) set.status = op.patch.status;

        if (Object.keys(set).length > 0) {
          await db.update(plannedWorkouts).set(set).where(eq(plannedWorkouts.id, op.workoutId));
          appliedCount += 1;
        }
        break;
      }

      case "create_workout": {
        const targetWeek = findWeekFor(op.workout.date);
        if (!targetWeek) continue;
        await db.insert(plannedWorkouts).values({
          planWeekId: targetWeek.id,
          date: op.workout.date,
          sport: op.workout.sport,
          type: op.workout.type,
          title: op.workout.title,
          durationMin: op.workout.durationMin,
          distanceKm: op.workout.distanceKm ?? null,
          verticalM: op.workout.verticalM ?? null,
          intensity: op.workout.intensity ?? null,
          description: op.workout.description,
          steps: op.workout.steps,
          key: op.workout.key,
          status: op.workout.status ?? "planned",
        });
        appliedCount += 1;
        break;
      }

      case "delete_workout": {
        const existing = await db
          .select()
          .from(plannedWorkouts)
          .where(eq(plannedWorkouts.id, op.workoutId))
          .get();
        if (!existing || !weekIds.has(existing.planWeekId)) continue;
        await db.delete(plannedWorkouts).where(eq(plannedWorkouts.id, op.workoutId));
        appliedCount += 1;
        break;
      }

      case "update_week": {
        const existing = weekByStart.get(op.weekStart);
        if (!existing) continue;
        const set: Partial<typeof planWeeks.$inferInsert> = {};
        if (op.patch.targetHours !== undefined) set.targetHours = op.patch.targetHours;
        if (op.patch.targetVerticalM !== undefined) set.targetVerticalM = op.patch.targetVerticalM;
        if (op.patch.targetLongMin !== undefined) set.targetLongMin = op.patch.targetLongMin;
        if (op.patch.isRecovery !== undefined) set.isRecovery = op.patch.isRecovery;
        if (op.patch.constraintTag !== undefined) set.constraintTag = op.patch.constraintTag;
        if (op.patch.maxHours !== undefined) set.maxHours = op.patch.maxHours;
        if (op.patch.constraintNote !== undefined) set.constraintNote = op.patch.constraintNote;
        if (op.patch.notes !== undefined) set.notes = op.patch.notes.join("\n");
        if (Object.keys(set).length > 0) {
          await db.update(planWeeks).set(set).where(eq(planWeeks.id, existing.id));
          appliedCount += 1;
        }
        break;
      }

      case "upsert_injury": {
        if (op.injuryId) {
          const existing = await db
            .select()
            .from(trainingInjuries)
            .where(eq(trainingInjuries.id, op.injuryId))
            .get();
          if (existing) {
            await db
              .update(trainingInjuries)
              .set({
                bodyPart: op.bodyPart,
                severity: op.severity,
                status: op.status,
                restrictions: op.restrictions,
                notes: op.notes,
                resolvedAt: op.status === "resolved" ? today : null,
                updatedAt: now,
              })
              .where(eq(trainingInjuries.id, op.injuryId));
            appliedCount += 1;
            break;
          }
        }
        await db.insert(trainingInjuries).values({
          bodyPart: op.bodyPart,
          severity: op.severity,
          status: op.status,
          restrictions: op.restrictions,
          notes: op.notes,
          reportedAt: today,
          resolvedAt: op.status === "resolved" ? today : null,
          updatedAt: now,
        });
        appliedCount += 1;
        break;
      }

      case "resolve_injury": {
        const existing = await db
          .select()
          .from(trainingInjuries)
          .where(eq(trainingInjuries.id, op.injuryId))
          .get();
        if (!existing) continue;
        await db
          .update(trainingInjuries)
          .set({
            status: "resolved",
            resolvedAt: today,
            notes: op.notes ? `${existing.notes ? `${existing.notes}\n` : ""}${op.notes}` : existing.notes,
            updatedAt: now,
          })
          .where(eq(trainingInjuries.id, op.injuryId));
        appliedCount += 1;
        break;
      }
    }
  }

  return { appliedCount };
}
