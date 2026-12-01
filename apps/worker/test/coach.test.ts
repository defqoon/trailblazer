import {
  addDays,
  type ChatThreadDetailDto,
  type ChatThreadDto,
  type CoachSendMessageResponseDto,
  type CurrentPlanDto,
} from "@trailblazer/shared";
import { trailRequest } from "@trailblazer/shared/testing";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../src/index";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true", GEMINI_API_KEY: "test-gemini-key" };
const call = (path: string, init?: RequestInit) =>
  app.request(`/api${path}`, { headers: { "content-type": "application/json" }, ...init }, devEnv);

function mockGeminiJson(payload: unknown) {
  return vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }],
        usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 120, totalTokenCount: 370 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
}

describe("coach API", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("handles clarifying chat, multi-week proposals, applying, and discarding", async () => {
    const planRes = await call("/plan", { method: "POST", body: JSON.stringify(trailRequest) });
    expect(planRes.status).toBe(201);
    const plan = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    const week1 = plan.weeks[0]!;
    const week2 = plan.weeks[1]!;
    const wo = week1.workouts[0]!;

    // 1. Create thread
    const threadRes = await call("/coach/threads", {
      method: "POST",
      body: JSON.stringify({ context: { weekStart: week1.weekStart } }),
    });
    expect(threadRes.status).toBe(201);
    const thread = (await threadRes.json()) as ChatThreadDto;

    // 2. Clarifying reply (no proposal)
    mockGeminiJson({
      reply: "Where in your knee does it hurt, and does it flare up only on downhills?",
      proposal: null,
    });
    const turn1Res = await call(`/coach/threads/${thread.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ message: "My knee feels weird" }),
    });
    expect(turn1Res.status).toBe(200);
    const turn1 = (await turn1Res.json()) as CoachSendMessageResponseDto;
    expect(turn1.assistantMessage.text).toContain("Where in your knee");
    expect(turn1.assistantMessage.proposal).toBeNull();
    expect(turn1.thread.title).toBe("My knee feels weird");

    // 3. Concrete multi-week proposal (edit workout + add bike + tag week busy + log injury)
    const bikeDate = addDays(week2.weekStart, 3);
    mockGeminiJson({
      reply: "Got it — let's protect your left knee this week and ease back in next week.",
      proposal: {
        summary: "Protect left knee & cap week 1 at 4h",
        ops: [
          {
            op: "update_week",
            weekStart: week1.weekStart,
            patch: {
              constraintTag: "injury",
              maxHours: 4,
              targetHours: 4,
              constraintNote: "Left knee niggle — avoid downhill impact",
            },
            reason: "Keep load low while knee settles",
          },
          {
            op: "update_workout",
            workoutId: wo.id,
            patch: {
              sport: "bike",
              title: "Easy low-impact spin",
              durationMin: 45,
              verticalM: 0,
            },
            reason: "Swap impact for cycling",
          },
          {
            op: "create_workout",
            workout: {
              date: bikeDate,
              sport: "mobility",
              type: "mobility",
              title: "Knee stability & glute activation",
              durationMin: 25,
              description: "Single-leg balance, clamshells, and hip bridges.",
              key: false,
            },
            reason: "Support knee recovery into next week",
          },
          {
            op: "upsert_injury",
            bodyPart: "Left knee",
            severity: "niggle",
            status: "active",
            restrictions: "Avoid steep downhill and high-impact running",
            notes: "Mild outer knee tightness on descents",
          },
        ],
      },
    });

    const turn2Res = await call(`/coach/threads/${thread.id}/messages`, {
      method: "POST",
      body: JSON.stringify({ message: "Outer left knee, mild on downhills, and cap me at 4h this week" }),
    });
    expect(turn2Res.status).toBe(200);
    const turn2 = (await turn2Res.json()) as CoachSendMessageResponseDto;
    const proposal = turn2.assistantMessage.proposal;
    expect(proposal).not.toBeNull();
    expect(proposal!.status).toBe("pending");
    expect(proposal!.preview).toHaveLength(4);

    // 4. Apply proposal
    const applyRes = await call(`/coach/proposals/${proposal!.id}/apply`, { method: "POST" });
    expect(applyRes.status).toBe(200);

    // Cannot apply twice
    const applyAgain = await call(`/coach/proposals/${proposal!.id}/apply`, { method: "POST" });
    expect(applyAgain.status).toBe(409);

    // Verify D1 state updated
    const after = (await (await call("/plan/current")).json()) as CurrentPlanDto;
    expect(after.weeks[0]!.constraintTag).toBe("injury");
    expect(after.weeks[0]!.maxHours).toBe(4);
    expect(after.weeks[0]!.workouts.find((w) => w.id === wo.id)?.title).toBe("Easy low-impact spin");
    expect(after.weeks[1]!.workouts.some((w) => w.title === "Knee stability & glute activation")).toBe(true);
    expect(after.injuries.some((i) => i.bodyPart === "Left knee" && i.status === "active")).toBe(true);

    // 5. Proposal discard path
    mockGeminiJson({
      reply: "We could also drop another workout if you want.",
      proposal: {
        summary: "Optional extra rest",
        ops: [{ op: "delete_workout", workoutId: wo.id, reason: "Extra rest" }],
      },
    });
    const turn3 = (await (
      await call(`/coach/threads/${thread.id}/messages`, {
        method: "POST",
        body: JSON.stringify({ message: "What if I want even more rest?" }),
      })
    ).json()) as CoachSendMessageResponseDto;
    const prop2 = turn3.assistantMessage.proposal!;
    const discardRes = await call(`/coach/proposals/${prop2.id}/discard`, { method: "POST" });
    expect(discardRes.status).toBe(200);

    // 6. Thread detail includes all messages & proposal statuses
    const detail = (await (await call(`/coach/threads/${thread.id}`)).json()) as ChatThreadDetailDto;
    expect(detail.messages).toHaveLength(6);
    expect(detail.messages[3]!.proposal?.status).toBe("applied");
    expect(detail.messages[5]!.proposal?.status).toBe("discarded");

    // 7. Delete thread
    expect((await call(`/coach/threads/${thread.id}`, { method: "DELETE" })).status).toBe(200);
  });
});
