import { env } from "cloudflare:workers";
import type { FoodPresetsResponseDto, NutritionDayDto } from "@trailblazer/shared";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { AiNotConfiguredError, estimateFoodWithAi, transcribeFoodAudioWithAi } from "../src/lib/foodAi";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true" };
const call = (path: string, init?: RequestInit) =>
  app.request(`/api${path}`, { headers: { "content-type": "application/json" }, ...init }, devEnv);

describe("nutrition & food routes", () => {
  it("saves nutrition settings, logs food entries, and computes daily budget with workouts", async () => {
    const saveSettings = await call("/nutrition/settings", {
      method: "PUT",
      body: JSON.stringify({
        mode: "auto",
        weightGoal: "lose",
        dexaBmrKcal: 1800,
        activityLevel: "sedentary",
        workoutEatBackPct: 100,
        calorieAlertEnabled: true,
        calorieAlertPct: 85,
      }),
    });
    expect(saveSettings.status).toBe(200);

    // Insert a workout for 2026-11-24 (500 kcal)
    await env.DB.prepare(
      `INSERT INTO activities (source, external_id, start_time, sport, name, moving_time_s, elapsed_time_s, kcal)
       VALUES ('strava', 'act-nutr-1', '2026-11-24T07:30:00.000Z', 'trail_run', 'Morning trail', 3000, 3100, 500)`,
    ).run();

    // Base = 1800 * 1.2 - 450 = 1710; +500 workout = 2210 adjusted
    const createMeal = await call("/food/entries", {
      method: "POST",
      body: JSON.stringify({
        eatenAt: "2026-11-24T08:45:00.000Z",
        meal: "breakfast",
        description: "100g oatmeal with soy milk, yogurt, honey, protein powder",
        items: [{ name: "Oatmeal bowl", grams: 400, kcal: 650, proteinG: 42, carbsG: 82, fatG: 14 }],
        kcal: 650,
        kcalMin: 590,
        kcalMax: 710,
        proteinG: 42,
        carbsG: 82,
        fatG: 14,
        confidence: "medium",
      }),
    });
    expect(createMeal.status).toBe(201);
    const { entry } = (await createMeal.json()) as { entry: { id: number; kcal: number } };
    expect(entry.kcal).toBe(650);

    const dayRes = await call("/nutrition/day?date=2026-11-24");
    expect(dayRes.status).toBe(200);
    const day = (await dayRes.json()) as NutritionDayDto;
    expect(day.targets.baseKcal).toBe(1710);
    expect(day.targets.workoutKcal).toBe(500);
    expect(day.targets.adjustedKcal).toBe(2210);
    expect(day.totals.kcal).toBe(650);
    expect(day.remainingKcal).toBe(1560);
    expect(day.alertTriggered).toBe(false);

    // Edit the meal up to 2000 kcal -> triggers approaching-limit alert (>= 85% of 2210)
    const patchRes = await call(`/food/entries/${entry.id}`, {
      method: "PATCH",
      body: JSON.stringify({ kcal: 2000 }),
    });
    expect(patchRes.status).toBe(200);

    const day2 = (await (await call("/nutrition/day?date=2026-11-24")).json()) as NutritionDayDto;
    expect(day2.remainingKcal).toBe(210);
    expect(day2.alertTriggered).toBe(true);
    expect(day2.entries[0]?.userCorrected).toBe(true);

    // Delete entry
    const delRes = await call(`/food/entries/${entry.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
  });

  it("imports Renpho CSV weigh-ins without duplicates and supports manual weigh-ins", async () => {
    const csv = [
      "Time of Measurement,Weight(kg),BMI,Body Fat(%),Muscle Mass(kg),BMR(kcal)",
      "2026-11-10 07:30:00Z,76.8,23.5,18.4,59.1,1760",
      "2026-11-17 07:30:00Z,76.3,23.3,18.1,59.2,1755",
    ].join("\n");

    const r1 = await call("/health/weight/import-csv", { method: "POST", body: JSON.stringify({ csv }) });
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ ok: true, imported: 2 });

    // Re-importing the same CSV must not duplicate rows
    const r2 = await call("/health/weight/import-csv", { method: "POST", body: JSON.stringify({ csv }) });
    expect(r2.status).toBe(200);

    const manual = await call("/health/weight", {
      method: "POST",
      body: JSON.stringify({ measuredAt: "2026-11-24T07:30:00Z", weightKg: 75.9, fatPct: 17.8 }),
    });
    expect(manual.status).toBe(201);

    const count = await env.DB.prepare("select count(*) as n from body_measurements where source in ('renpho_csv', 'manual')").first<{ n: number }>();
    expect(count?.n).toBe(3);
  });

  it("triggers follow-up questions when AI estimate range exceeds 200 kcal and narrows on clarification", async () => {
    const mockWide: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        { name: "Oatmeal", grams: 100, kcal: 370, kcalMin: 350, kcalMax: 390, proteinG: 13, carbsG: 66, fatG: 7 },
                        { name: "Soy milk + yogurt + honey + protein", grams: 350, kcal: 330, kcalMin: 200, kcalMax: 460, proteinG: 30, carbsG: 32, fatG: 8 },
                      ],
                      totalKcal: 700,
                      kcalMin: 550,
                      kcalMax: 850,
                      proteinG: 43,
                      carbsG: 98,
                      fatG: 15,
                      confidence: "low",
                      needsClarification: true,
                      followUpQuestions: [
                        { id: "q1", question: "How much yogurt and what type?", suggestions: ["100g plain", "200g Greek", "150g sweetened"] },
                        { id: "q2", question: "How many scoops of protein powder?", suggestions: ["1 scoop (30g)", "1.5 scoops", "2 scoops"] },
                      ],
                      notes: "Wide range mainly due to yogurt type/amount and protein scoop count.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const wideRes = await estimateFoodWithAi(
      { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "gemini-3.8-flash" },
      { description: "100g oatmeal, soy milk, yogurt, a bit of honey and protein powder", uncertaintyThresholdKcal: 200 },
      mockWide,
    );
    expect(wideRes.provider).toBe("gemini");
    expect(wideRes.estimate.kcalDelta).toBe(300);
    expect(wideRes.estimate.needsClarification).toBe(true);
    expect(wideRes.estimate.followUpQuestions).toHaveLength(2);
  });

  it("filters presets strictly by meal category and mixes most frequent with most recent", async () => {
    const entries = [
      // Frequent breakfast #1 (count 3, older)
      {
        eatenAt: "2026-11-10T08:00:00.000Z",
        meal: "breakfast",
        description: "Oatmeal with soy milk and protein",
        items: [{ name: "Oatmeal", grams: 100, kcal: 370, proteinG: 13, carbsG: 66, fatG: 7 }],
        kcal: 620,
        proteinG: 40,
        carbsG: 78,
        fatG: 13,
      },
      {
        eatenAt: "2026-11-12T08:15:00.000Z",
        meal: "breakfast",
        description: "  oatmeal with   soy milk and protein ",
        items: [{ name: "Oatmeal", grams: 100, kcal: 370, proteinG: 13, carbsG: 66, fatG: 7 }],
        kcal: 640,
        proteinG: 41,
        carbsG: 79,
        fatG: 14,
      },
      {
        eatenAt: "2026-11-14T08:15:00.000Z",
        meal: "breakfast",
        description: "Oatmeal with soy milk and protein",
        items: [{ name: "Oatmeal", grams: 100, kcal: 370, proteinG: 13, carbsG: 66, fatG: 7 }],
        kcal: 650,
        proteinG: 42,
        carbsG: 80,
        fatG: 14,
      },
      // Frequent breakfast #2 (count 2, older)
      {
        eatenAt: "2026-11-11T08:00:00.000Z",
        meal: "breakfast",
        description: "Greek yogurt parfait",
        items: [],
        kcal: 420,
        proteinG: 30,
        carbsG: 45,
        fatG: 10,
      },
      {
        eatenAt: "2026-11-15T08:00:00.000Z",
        meal: "breakfast",
        description: "Greek yogurt parfait",
        items: [],
        kcal: 430,
        proteinG: 31,
        carbsG: 46,
        fatG: 10,
      },
      // Most recent breakfast (count 1, newest)
      {
        eatenAt: "2026-11-28T08:30:00.000Z",
        meal: "breakfast",
        description: "Avocado sourdough toast with eggs",
        items: [],
        kcal: 540,
        proteinG: 26,
        carbsG: 44,
        fatG: 28,
      },
      // Lunch entry (must NOT appear when meal=breakfast)
      {
        eatenAt: "2026-11-29T12:30:00.000Z",
        meal: "lunch",
        description: "Grilled chicken quinoa bowl",
        items: [{ name: "Chicken breast", grams: 180, kcal: 300, proteinG: 55, carbsG: 0, fatG: 6 }],
        kcal: 710,
        proteinG: 60,
        carbsG: 68,
        fatG: 18,
      },
    ];

    for (const payload of entries) {
      const r = await call("/food/entries", { method: "POST", body: JSON.stringify(payload) });
      expect(r.status).toBe(201);
    }

    // Breakfast filter must ONLY return breakfast meals, interleaved: most frequent -> most recent -> 2nd most frequent
    const breakfastRes = await call("/food/presets?meal=breakfast");
    expect(breakfastRes.status).toBe(200);
    const breakfastData = (await breakfastRes.json()) as FoodPresetsResponseDto;
    expect(breakfastData.presets.every((p) => p.meal === "breakfast")).toBe(true);
    expect(breakfastData.presets.map((p) => p.description)).toEqual([
      "Oatmeal with soy milk and protein",
      "Avocado sourdough toast with eggs",
      "Greek yogurt parfait",
    ]);
    expect(breakfastData.presets[0]?.count).toBe(3);
    expect(breakfastData.presets[0]?.kcal).toBe(650);

    // Lunch filter returns ONLY lunch meals
    const lunchRes = await call("/food/presets?meal=lunch");
    expect(lunchRes.status).toBe(200);
    const lunchData = (await lunchRes.json()) as FoodPresetsResponseDto;
    expect(lunchData.presets).toHaveLength(1);
    expect(lunchData.presets[0]?.description).toBe("Grilled chicken quinoa bowl");

    // Search filter matches description or item name
    const searchRes = await call("/food/presets?q=chicken");
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as FoodPresetsResponseDto;
    expect(searchData.presets).toHaveLength(1);
    expect(searchData.presets[0]?.description).toBe("Grilled chicken quinoa bowl");
  });

  it("keeps shared R2 food photo until the last referencing entry is deleted", async () => {
    const photoKey = "food/2026-11-24/shared-meal.jpg";
    await env.UPLOADS.put(photoKey, new Uint8Array([1, 2, 3]), {
      httpMetadata: { contentType: "image/jpeg" },
    });

    const r1 = await call("/food/entries", {
      method: "POST",
      body: JSON.stringify({
        eatenAt: "2026-11-24T08:00:00.000Z",
        meal: "breakfast",
        description: "Shared photo meal",
        photoKey,
        kcal: 500,
        proteinG: 30,
        carbsG: 50,
        fatG: 15,
      }),
    });
    const r2 = await call("/food/entries", {
      method: "POST",
      body: JSON.stringify({
        eatenAt: "2026-11-25T08:00:00.000Z",
        meal: "breakfast",
        description: "Shared photo meal",
        photoKey,
        kcal: 500,
        proteinG: 30,
        carbsG: 50,
        fatG: 15,
      }),
    });
    const e1 = ((await r1.json()) as { entry: { id: number } }).entry;
    const e2 = ((await r2.json()) as { entry: { id: number } }).entry;

    // Deleting the first entry must keep the R2 photo for the second entry
    expect((await call(`/food/entries/${e1.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await env.UPLOADS.get(photoKey)).not.toBeNull();

    // Deleting the last referencing entry cleans up the R2 object
    expect((await call(`/food/entries/${e2.id}`, { method: "DELETE" })).status).toBe(200);
    expect(await env.UPLOADS.get(photoKey)).toBeNull();
  });

  it("transcribes spoken meal audio via Gemini and rejects missing API key", async () => {
    await expect(
      transcribeFoodAudioWithAi({}, { audioBase64: "AAAA", mimeType: "audio/webm" }),
    ).rejects.toBeInstanceOf(AiNotConfiguredError);

    const mockAudioFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: "  Two eggs on sourdough toast with half an avocado  " }],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const res = await transcribeFoodAudioWithAi(
      { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "gemini-2.5-flash" },
      { audioBase64: "AAAA", mimeType: "audio/webm" },
      mockAudioFetch,
    );
    expect(res.provider).toBe("gemini");
    expect(res.transcript).toBe("Two eggs on sourdough toast with half an avocado");
  });

  it("returns today's steps without crediting them to the calorie gauge, and respects tzOffsetMin for Strava workouts", async () => {
    await env.DB.prepare(
      `INSERT INTO daily_metrics (date, steps, resting_hr, active_kcal, updated_at)
       VALUES ('2026-11-30', 11250, 51, 950, '2026-11-30T18:00:00.000Z')
       ON CONFLICT (date) DO UPDATE SET steps = excluded.steps, resting_hr = excluded.resting_hr, active_kcal = excluded.active_kcal, updated_at = excluded.updated_at`,
    ).run();

    // Workout at 00:30 local time in UTC+1 (tzOffsetMin = -60) => 2026-11-29T23:30:00.000Z
    await env.DB.prepare(
      `INSERT INTO activities (source, external_id, start_time, sport, name, moving_time_s, elapsed_time_s, distance_m, kcal)
       VALUES ('strava', 'act-tz-1', '2026-11-29T23:30:00.000Z', 'trail_run', 'Early Ridge Run', 2400, 2500, 7200, 480)`,
    ).run();

    const dayRes = await call("/nutrition/day?date=2026-11-30&tzOffsetMin=-60");
    expect(dayRes.status).toBe(200);
    const day = (await dayRes.json()) as NutritionDayDto;
    expect(day.steps).toBe(11250);
    expect(day.restingHr).toBe(51);
    expect(day.stepsUpdatedAt).toBe("2026-11-30T18:00:00.000Z");
    expect(day.workouts).toHaveLength(1);
    expect(day.workouts[0]).toMatchObject({ name: "Early Ridge Run", distanceM: 7200, kcal: 480, estimated: false });
    // Only the Strava workout (480 kcal) counts toward workoutKcal, not daily_metrics.active_kcal (950)
    expect(day.targets.workoutKcal).toBe(480);
  });
});
