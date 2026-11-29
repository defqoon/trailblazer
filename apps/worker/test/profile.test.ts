import { env } from "cloudflare:workers";
import type { NutritionDayDto, ProfileDto } from "@trailblazer/shared";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { extractDexaWithGemini } from "../src/lib/dexaAi";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true" };
const call = (path: string, init?: RequestInit) =>
  app.request(`/api${path}`, { headers: { "content-type": "application/json" }, ...init }, devEnv);

describe("profile & dexa routes", () => {
  it("reports completed=false initially, saves profile with height, and feeds DEXA BMR into nutrition", async () => {
    const initial = (await (await call("/profile")).json()) as ProfileDto;
    expect(initial.completed).toBe(false);

    const savedRes = await call("/profile", {
      method: "PUT",
      body: JSON.stringify({ age: 36, sex: "male", weightKg: 76.5, heightCm: 181 }),
    });
    expect(savedRes.status).toBe(200);
    const saved = (await savedRes.json()) as ProfileDto;
    expect(saved.completed).toBe(true);
    expect(saved.profile).toMatchObject({ age: 36, sex: "male", weightKg: 76.5, heightCm: 181 });

    // Add a manual confirmed DEXA scan with explicit BMR & lean mass
    const dexaRes = await call("/dexa/manual", {
      method: "POST",
      body: JSON.stringify({
        scanDate: "2026-11-20",
        totalFatPct: 16.2,
        leanMassKg: 61.5,
        fatMassKg: 12.4,
        bmrKcal: 1840,
      }),
    });
    expect(dexaRes.status).toBe(201);
    const { scan } = (await dexaRes.json()) as { scan: { id: number; status: string; bmrKcal: number } };
    expect(scan.status).toBe("confirmed");
    expect(scan.bmrKcal).toBe(1840);

    // Nutrition day automatically picks up the confirmed DEXA RMR
    const day = (await (await call("/nutrition/day?date=2026-11-29")).json()) as NutritionDayDto;
    expect(day.targets.bmr.source).toBe("dexa_bmr");
    expect(day.targets.bmr.bmrKcal).toBe(1840);

    // Profile now lists the DEXA scan and automatically updated bodyFatPct, weightKg (61.5 + 12.4 = 73.9), and dexa flag
    const after = (await (await call("/profile")).json()) as ProfileDto;
    expect(after.dexaScans).toHaveLength(1);
    expect(after.profile?.dexa).toEqual({ recent: true, date: "2026-11-20" });
    expect(after.profile?.bodyFatPct).toBe(16.2);
    expect(after.profile?.weightKg).toBe(73.9);

    // Delete DEXA scan
    const delRes = await call(`/dexa/${scan.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
  });

  it("extracts DEXA metrics from Gemini response", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      scanDate: "2026-10-15",
                      totalFatPct: 15.8,
                      fatMassKg: 11.9,
                      leanMassKg: 60.4,
                      boneMassKg: 3.1,
                      visceralFatG: 320,
                      boneDensityTScore: 1.2,
                      bmrKcal: 1790,
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const res = await extractDexaWithGemini(
      { GEMINI_API_KEY: "test-key", GEMINI_MODEL: "gemini-2.5-flash" },
      "ZmFrZQ==",
      "application/pdf",
      mockFetch,
    );
    expect(res.values).toMatchObject({
      scanDate: "2026-10-15",
      totalFatPct: 15.8,
      leanMassKg: 60.4,
      bmrKcal: 1790,
    });
  });
});
