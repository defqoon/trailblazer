import { addDays, buildPlan, type CurrentPlanDto, type InjuryDto, type WorkoutDto } from "@trailblazer/shared";
import { trailRequest } from "@trailblazer/shared/testing";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true" };
const call = (path: string, init?: RequestInit) =>
  app.request(`/api${path}`, { headers: { "content-type": "application/json" }, ...init }, devEnv);

describe("plan API", () => {
  it("returns no plan initially", async () => {
    const res = await call("/plan/current");
    expect(res.status).toBe(200);
    const body = (await res.json()) as CurrentPlanDto;
    expect(body.plan).toBeNull();
  });

  it("rejects invalid input", async () => {
    const res = await call("/plan", { method: "POST", body: JSON.stringify({ goal: {} }) });
    expect(res.status).toBe(400);
  });

  it("creates, reads, updates and archives a plan", async () => {
    const created = await call("/plan", { method: "POST", body: JSON.stringify(trailRequest) });
    expect(created.status).toBe(201);

    const res = await call("/plan/current");
    const body = (await res.json()) as CurrentPlanDto;
    const expected = buildPlan(trailRequest);
    expect(body.goal?.name).toBe(trailRequest.goal.name);
    expect(body.weeks).toHaveLength(expected.weeks.length);
    expect(body.weeks.flatMap((w) => w.workouts)).toHaveLength(expected.workouts.flat().length);
    expect(body.profile?.age).toBe(trailRequest.profile.age);

    const firstWeek = body.weeks[0]!;
    expect(firstWeek.notes).toEqual(expected.weeks[0]!.notes);
    expect(Array.isArray(firstWeek.sports)).toBe(true);
    const wo = firstWeek.workouts[0]!;
    expect(wo.steps.length).toBeGreaterThan(0);
    expect(typeof wo.key).toBe("boolean");

    const patched = await call(`/workouts/${wo.id}`, { method: "PATCH", body: JSON.stringify({ status: "done" }) });
    expect(patched.status).toBe(200);
    const after = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    expect(after.weeks[0]!.workouts[0]!.status).toBe("done");

    expect((await call("/plan/current", { method: "DELETE" })).status).toBe(200);
    const gone = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    expect(gone.plan).toBeNull();
    expect(gone.profile).not.toBeNull(); // profile kept for prefilling the next plan
  });

  it("supports manual workout CRUD, rescheduling across weeks, week constraints, and injuries", async () => {
    const created = await call("/plan", { method: "POST", body: JSON.stringify(trailRequest) });
    expect(created.status).toBe(201);

    const initial = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    const week1 = initial.weeks[0]!;
    const week2 = initial.weeks[1]!;
    const wo = week1.workouts[0]!;

    // 1. Update week constraints
    const weekPatch = await call(`/plan/weeks/${week1.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        constraintTag: "busy",
        maxHours: 4,
        constraintNote: "Work trip Tue-Thu",
        isRecovery: true,
        targetHours: 4,
      }),
    });
    expect(weekPatch.status).toBe(200);

    // 2. Edit workout and move it into week 2
    const targetDate = addDays(week2.weekStart, 2);
    const editRes = await call(`/workouts/${wo.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: "Moved easy run",
        durationMin: 40,
        date: targetDate,
      }),
    });
    expect(editRes.status).toBe(200);
    const edited = (await editRes.json()) as WorkoutDto;
    expect(edited.title).toBe("Moved easy run");
    expect(edited.date).toBe(targetDate);

    // 3. Reject moving outside plan range
    const badMove = await call(`/workouts/${wo.id}`, {
      method: "PATCH",
      body: JSON.stringify({ date: "2020-01-01" }),
    });
    expect(badMove.status).toBe(400);

    // 4. Create a new workout in week 1, then delete it
    const addRes = await call(`/plan/weeks/${week1.id}/workouts`, {
      method: "POST",
      body: JSON.stringify({
        date: addDays(week1.weekStart, 1),
        sport: "bike",
        type: "easy",
        title: "Spin bike recovery",
        durationMin: 45,
        intensity: "Z1-Z2",
        description: "Low impact spin",
        steps: [{ label: "Easy spin", durationMin: 45, intensity: "Z1-Z2" }],
        key: false,
      }),
    });
    expect(addRes.status).toBe(201);
    const added = (await addRes.json()) as WorkoutDto;
    expect(added.sport).toBe("bike");

    const delRes = await call(`/workouts/${added.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);

    // 5. Injury CRUD + resolvedAt lifecycle
    const injCreate = await call("/injuries", {
      method: "POST",
      body: JSON.stringify({
        bodyPart: "Left knee",
        severity: "niggle",
        status: "active",
        restrictions: "Avoid steep downhill",
      }),
    });
    expect(injCreate.status).toBe(201);
    const inj = (await injCreate.json()) as InjuryDto;
    expect(inj.resolvedAt).toBeNull();

    const injResolve = await call(`/injuries/${inj.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "resolved" }),
    });
    expect(injResolve.status).toBe(200);
    const resolved = (await injResolve.json()) as InjuryDto;
    expect(resolved.status).toBe("resolved");
    expect(resolved.resolvedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // Verify GET /plan/current reflects everything
    const after = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    expect(after.weeks[0]!.constraintTag).toBe("busy");
    expect(after.weeks[0]!.maxHours).toBe(4);
    expect(after.weeks[0]!.constraintNote).toBe("Work trip Tue-Thu");
    expect(after.weeks[1]!.workouts.some((w) => w.id === wo.id && w.title === "Moved easy run")).toBe(true);
    expect(after.injuries.some((i) => i.id === inj.id && i.status === "resolved")).toBe(true);

    expect((await call(`/injuries/${inj.id}`, { method: "DELETE" })).status).toBe(200);
  });
});
