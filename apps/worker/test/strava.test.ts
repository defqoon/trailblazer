import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { app } from "../src/index";
import {
  saveTokens,
  storeActivities,
  summarizeActivities,
  syncRecentStravaActivities,
  type StravaActivity,
} from "../src/integrations/strava";
import { safeReturnPath } from "../src/routes/strava";

const devEnv = { ...env, DEV_BYPASS_AUTH: "true", STRAVA_CLIENT_ID: "123", STRAVA_CLIENT_SECRET: "secret" };

const act = (daysAgo: number, sport_type: string, minutes: number, maxHr?: number): StravaActivity => ({
  id: Math.floor(Math.random() * 1e9),
  name: sport_type,
  sport_type,
  start_date: new Date(Date.UTC(2026, 10, 20) - daysAgo * 86_400_000).toISOString(),
  moving_time: minutes * 60,
  elapsed_time: minutes * 60,
  distance: 0,
  total_elevation_gain: 0,
  max_heartrate: maxHr,
});

describe("summarizeActivities", () => {
  it("derives current training from the last 6 weeks", () => {
    const acts: StravaActivity[] = [];
    for (let w = 0; w < 6; w++) {
      acts.push(act(w * 7 + 1, "TrailRun", 60), act(w * 7 + 3, "TrailRun", 60), act(w * 7 + 5, "Hike", 180, 181));
      acts.push(act(w * 7 + 2, "RockClimbing", 120), act(w * 7 + 4, "RockClimbing", 120));
    }
    acts.push(act(70, "Run", 300, 192)); // outside the window, but counts for max HR
    const s = summarizeActivities(acts, new Date(Date.UTC(2026, 10, 20)));
    expect(s.weeklyHours).toBe(5);
    expect(s.sessionsPerWeek).toBe(3);
    expect(s.longestSessionMin).toBe(180);
    expect(s.sports).toEqual(["trail_run", "hike"]);
    expect(s.regular).toEqual([{ sport: "climbing", perWeek: 2, avgMin: 120 }]);
    expect(s.maxHrObserved).toBe(192);
  });
});

describe("Strava OAuth routes", () => {
  it("reports configuration and connection status", async () => {
    const res = await app.request("/api/strava/status", {}, devEnv);
    expect(await res.json()).toMatchObject({ configured: true, connected: false });
  });

  it("redirects to Strava with a state cookie", async () => {
    const res = await app.request("http://localhost/api/strava/connect?return=/plan/new", {}, devEnv);
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.hostname).toBe("www.strava.com");
    expect(loc.searchParams.get("redirect_uri")).toBe("http://localhost/api/strava/callback");
    expect(loc.searchParams.get("scope")).toBe("read,activity:read_all");
    expect(res.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("rejects a callback with a mismatched state", async () => {
    const res = await app.request(
      "http://localhost/api/strava/callback?state=evil&code=x",
      { headers: { cookie: `tb_strava_oauth=${encodeURIComponent(JSON.stringify({ state: "good", ret: "/" }))}` } },
      devEnv,
    );
    expect(res.status).toBe(400);
  });

  it("only allows local return paths", () => {
    expect(safeReturnPath("/plan/new")).toBe("/plan/new");
    expect(safeReturnPath("//evil.com")).toBe("/settings");
    expect(safeReturnPath("https://evil.com")).toBe("/settings");
    expect(safeReturnPath("/\\evil.com")).toBe("/settings");
  });

  it("syncs recent Strava activities, fetches exact detail calories, and preserves them on subsequent list upserts", async () => {
    const keyBytes = new Uint8Array(32).fill(7);
    const encKey = btoa(String.fromCharCode(...keyBytes));
    const syncEnv = { ...devEnv, TOKEN_ENC_KEY: encKey };

    await saveTokens(syncEnv, {
      accessToken: "test-access",
      refreshToken: "test-refresh",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      athlete: { id: 42, firstname: "Thomas" },
      scope: "read,activity:read_all",
    });

    const nowIso = new Date().toISOString();
    const listItem: StravaActivity = {
      id: 999001,
      name: "Lunch Trail Run",
      sport_type: "TrailRun",
      start_date: nowIso,
      moving_time: 2700,
      elapsed_time: 2800,
      distance: 8400,
      total_elevation_gain: 240,
    };

    let detailCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/athlete/activities")) {
        return new Response(JSON.stringify([listItem]), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.includes("/activities/999001")) {
        detailCalls += 1;
        return new Response(JSON.stringify({ ...listItem, calories: 612 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    const res = await syncRecentStravaActivities(syncEnv, 14, mockFetch);
    expect(res.synced).toBe(1);
    expect(detailCalls).toBe(1);

    const stored = await env.DB.prepare(
      `SELECT name, distance_m AS distanceM, kcal FROM activities WHERE source = 'strava' AND external_id = '999001'`,
    ).first<{ name: string; distanceM: number; kcal: number | null }>();
    expect(stored).toEqual({ name: "Lunch Trail Run", distanceM: 8400, kcal: 612 });

    // A later list-only upsert (without calories) must keep the exact 612 kcal
    await storeActivities(syncEnv, [{ ...listItem, calories: undefined }]);
    const afterUpsert = await env.DB.prepare(
      `SELECT kcal FROM activities WHERE source = 'strava' AND external_id = '999001'`,
    ).first<{ kcal: number | null }>();
    expect(afterUpsert?.kcal).toBe(612);

    // Status endpoint now includes lastSyncAt
    const statusRes = await app.request("/api/strava/status", {}, syncEnv);
    expect(await statusRes.json()).toMatchObject({
      configured: true,
      connected: true,
      lastSyncAt: res.syncedAt,
    });
  });

  it("fetches exact detail calories even when kilojoules is present (e.g. Garmin running power) and never overwrites with kJ estimate", async () => {
    const keyBytes = new Uint8Array(32).fill(9);
    const encKey = btoa(String.fromCharCode(...keyBytes));
    const syncEnv = { ...devEnv, TOKEN_ENC_KEY: encKey };

    await saveTokens(syncEnv, {
      accessToken: "test-access",
      refreshToken: "test-refresh",
      expiresAt: Math.floor(Date.now() / 1000) + 3600,
      athlete: { id: 42, firstname: "Thomas" },
      scope: "read,activity:read_all",
    });

    const nowIso = new Date().toISOString();
    const listItem: StravaActivity = {
      id: 999002,
      name: "Afternoon Run",
      sport_type: "Run",
      start_date: nowIso,
      moving_time: 1800,
      elapsed_time: 1820,
      distance: 5200,
      total_elevation_gain: 45,
      kilojoules: 543, // would estimate 541 kcal if converted as cycling power
    };

    // Simulate a previously synced row that only stored the kilojoules estimate (541 kcal)
    await storeActivities(syncEnv, [listItem]);
    const before = await env.DB.prepare(
      `SELECT kcal FROM activities WHERE source = 'strava' AND external_id = '999002'`,
    ).first<{ kcal: number | null }>();
    expect(before?.kcal).toBe(541);

    let detailCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/athlete/activities")) {
        return new Response(JSON.stringify([{ ...listItem }]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/activities/999002")) {
        detailCalls += 1;
        return new Response(JSON.stringify({ ...listItem, calories: 360 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("not found", { status: 404 });
    };

    // Sync upgrades the 541 kcal estimate to exact 360 kcal from detail
    await syncRecentStravaActivities(syncEnv, 14, mockFetch);
    expect(detailCalls).toBe(1);
    const upgraded = await env.DB.prepare(
      `SELECT kcal FROM activities WHERE source = 'strava' AND external_id = '999002'`,
    ).first<{ kcal: number | null }>();
    expect(upgraded?.kcal).toBe(360);

    // Second sync skips detail fetch because kcalSource is already 'detail'
    await syncRecentStravaActivities(syncEnv, 14, mockFetch);
    expect(detailCalls).toBe(1);

    // A later list-only upsert with kilojoules must NOT overwrite exact 360 kcal
    await storeActivities(syncEnv, [{ ...listItem, calories: undefined }]);
    const preserved = await env.DB.prepare(
      `SELECT kcal FROM activities WHERE source = 'strava' AND external_id = '999002'`,
    ).first<{ kcal: number | null }>();
    expect(preserved?.kcal).toBe(360);
  });
});
