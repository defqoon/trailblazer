import { env } from "cloudflare:workers";
import type { NutritionDayDto, ProfileDto } from "@trailblazer/shared";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import { extractBodySpecCacheId, fetchBodySpecReport, parseBodySpecRmr } from "../src/lib/bodyspec";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true" };
const call = (path: string, init?: RequestInit) =>
  app.request(`/api${path}`, { headers: { "content-type": "application/json" }, ...init }, devEnv);

describe("profile & bodyspec dexa routes", () => {
  it("extracts cache IDs from BodySpec shared URLs and selects Cunningham RMR", () => {
    expect(extractBodySpecCacheId("https://www.bodyspec.com/shared-dexa/68ecc7009d7a4c138927b40ba1b8ddfc")).toBe(
      "68ecc7009d7a4c138927b40ba1b8ddfc",
    );
    expect(extractBodySpecCacheId("68ecc7009d7a4c138927b40ba1b8ddfc")).toBe("68ecc7009d7a4c138927b40ba1b8ddfc");
    expect(extractBodySpecCacheId("https://example.com/shared-dexa/68ecc7009d7a4c138927b40ba1b8ddfc")).toBeNull();

    const rmr = parseBodySpecRmr("HTW_FFM#2151#CNH_FFM#2110#DLZ_HWG#1971#MSJ_FFM#1855");
    expect(rmr.cunninghamKcal).toBe(2110);
    expect(rmr.all).toEqual({ HTW_FFM: 2151, CNH_FFM: 2110, DLZ_HWG: 1971, MSJ_FFM: 1855 });
  });

  it("parses BodySpec GraphQL response with exact kg, g, %, and Cunningham RMR", async () => {
    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: {
            reports: {
              dexa: {
                id: "68ecc7009d7a4c138927b40ba1b8ddfc",
                error: null,
                summary: [
                  {
                    start: { full: "2026-08-05" },
                    fat: 16760.15,
                    lean: 69739.08,
                    bone: 3439.47,
                  },
                ],
                sections: [
                  { metric: "BODY_FAT_PCT", results: [{ start: { date: "2026-08-05" }, value: 18.635, parse: "" }] },
                  { metric: "VAT_MASS", results: [{ start: { date: "2026-08-05" }, value: 1.0195, parse: "" }] },
                  {
                    metric: "RMR_ESTIMATE",
                    results: [
                      {
                        start: { date: "2026-08-05" },
                        value: 0,
                        parse: "HTW_FFM#2151#CNH_FFM#2110#DLZ_HWG#1971#MSJ_FFM#1855",
                      },
                    ],
                  },
                ],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const scans = await fetchBodySpecReport("68ecc7009d7a4c138927b40ba1b8ddfc", mockFetch);
    expect(scans).toHaveLength(1);
    expect(scans[0]).toMatchObject({
      scanDate: "2026-08-05",
      sourceUrl: "https://www.bodyspec.com/shared-dexa/68ecc7009d7a4c138927b40ba1b8ddfc",
      fatMassKg: 16.76,
      leanMassKg: 69.74,
      boneMassKg: 3.44,
      weightKg: 89.9,
      totalFatPct: 18.6,
      visceralFatG: 462,
      bmrKcal: 2110,
    });
  });

  it("saves profile, auto-updates from DEXA, feeds RMR into nutrition, and returns latest Renpho scale reading", async () => {
    const initial = (await (await call("/profile")).json()) as ProfileDto;
    expect(initial.completed).toBe(false);

    const savedRes = await call("/profile", {
      method: "PUT",
      body: JSON.stringify({ age: 36, sex: "male", weightKg: 89.0, heightCm: 185 }),
    });
    expect(savedRes.status).toBe(200);

    // Log a Renpho/Health Connect weigh-in
    await call("/health/weight", {
      method: "POST",
      body: JSON.stringify({ measuredAt: "2026-11-28T07:30:00Z", weightKg: 88.2, fatPct: 17.9 }),
    });

    // Save a DEXA scan with Cunningham RMR
    const dexaRes = await call("/dexa/manual", {
      method: "POST",
      body: JSON.stringify({
        scanDate: "2026-08-05",
        totalFatPct: 18.6,
        leanMassKg: 69.74,
        fatMassKg: 16.76,
        boneMassKg: 3.44,
        bmrKcal: 2110,
      }),
    });
    expect(dexaRes.status).toBe(201);
    const { scan } = (await dexaRes.json()) as { scan: { id: number; bmrKcal: number } };

    // Nutrition day automatically uses the DEXA Cunningham RMR
    const day = (await (await call("/nutrition/day?date=2026-11-29")).json()) as NutritionDayDto;
    expect(day.targets.bmr.source).toBe("dexa_bmr");
    expect(day.targets.bmr.bmrKcal).toBe(2110);

    // Profile exposes both latest DEXA and latest Renpho scale reading
    const after = (await (await call("/profile")).json()) as ProfileDto;
    expect(after.dexaScans).toHaveLength(1);
    expect(after.profile?.bodyFatPct).toBe(18.6);
    expect(after.profile?.weightKg).toBe(89.9);
    expect(after.latestScale).toMatchObject({ weightKg: 88.2, fatPct: 17.9 });

    const delRes = await call(`/dexa/${scan.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
  });
});
