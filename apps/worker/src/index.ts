import { Hono } from "hono";
import type { AppEnv, Env, Job } from "./env";
import { loadTokens, stravaConfigured, syncRecentStravaActivities } from "./integrations/strava";
import { requireAccess } from "./lib/access";
import { coachRoutes } from "./routes/coach";
import { foodRoutes, processFoodEstimationJob } from "./routes/food";
import { healthRoutes } from "./routes/health";
import { nutritionRoutes } from "./routes/nutrition";
import { planRoutes } from "./routes/plan";
import { profileRoutes } from "./routes/profile";
import { stravaRoutes } from "./routes/strava";

export const app = new Hono<AppEnv>().basePath("/api");

// Public endpoints (must be excluded from the Access policy as a bypass path):
// Strava webhook verification + delivery will be mounted here in milestone 2.

app.use("*", requireAccess());

app.get("/me", (c) => c.json({ email: c.get("userEmail") }));
app.get("/health", async (c) => {
  const row = await c.env.DB.prepare("select 1 as ok").first<{ ok: number }>();
  return c.json({ ok: row?.ok === 1 });
});

app.route("/", planRoutes);
app.route("/", coachRoutes);
app.route("/", profileRoutes);
app.route("/", stravaRoutes);
app.route("/", healthRoutes);
app.route("/", foodRoutes);
app.route("/", nutritionRoutes);

app.notFound((c) => c.json({ error: "not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "internal error" }, 500);
});

export default {
  fetch: app.fetch,

  async scheduled(controller: ScheduledController, env: Env, _ctx: ExecutionContext) {
    switch (controller.cron) {
      case "0 * * * *": // Hourly Strava activity sync
        if (stravaConfigured(env) && (await loadTokens(env).catch(() => null))) {
          await syncRecentStravaActivities(env, 3).catch((e) => console.error("Hourly Strava sync failed", e));
        }
        break;
      case "15 */6 * * *": // Renpho pull (milestone 6)
      case "0 3 * * *": // plan adaptation (milestone 8)
        console.log("cron not yet implemented", controller.cron);
        break;
    }
  },

  async queue(batch: MessageBatch<Job>, env: Env) {
    for (const msg of batch.messages) {
      try {
        if (msg.body.kind === "food.estimate") {
          await processFoodEstimationJob(env, msg.body.entryId, msg.body.attempt);
        } else {
          console.log("job not yet implemented", msg.body.kind);
        }
      } catch (err) {
        console.error("queue job failed", msg.body.kind, err);
      }
      msg.ack();
    }
  },
} satisfies ExportedHandler<Env, Job>;
