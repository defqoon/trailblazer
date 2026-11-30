import type { AiUsageDto, MealType } from "@trailblazer/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { CalorieGauge } from "../components/CalorieGauge";
import { StepsCard } from "../components/StepsCard";
import { Badge, Button, Card } from "../components/ui";
import { api } from "../lib/api";
import {
  maybeNotifyCalorieLimit,
  notificationPermission,
  requestNotificationPermission,
} from "../lib/notifications";
import { localIsoDate, useNutritionDay } from "../lib/nutrition";
import { useStravaStatus, useSyncStrava } from "../lib/strava";

const MEAL_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
  during_activity: "Fueling",
};

function sportIcon(sport: string): string {
  const s = sport.toLowerCase();
  if (s.includes("run") || s.includes("trail")) return "🏃";
  if (s.includes("cycl") || s.includes("bike") || s.includes("mtb") || s.includes("ride")) return "🚴";
  if (s.includes("hike") || s.includes("walk")) return "🥾";
  if (s.includes("swim")) return "🏊";
  if (s.includes("strength") || s.includes("weight")) return "🏋️";
  if (s.includes("climb")) return "🧗";
  if (s.includes("ski")) return "⛷️";
  return "⚡";
}

function fmtDuration(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export function TodayPage() {
  const today = localIsoDate();
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<{ email: string }>("/me") });
  const dayQuery = useNutritionDay(today);
  const aiUsage = useQuery({ queryKey: ["ai", "usage"], queryFn: () => api<AiUsageDto>("/ai/usage") });
  const stravaStatus = useStravaStatus();
  const syncStrava = useSyncStrava();
  const day = dayQuery.data;
  const [notifPerm, setNotifPerm] = useState<"granted" | "denied" | "prompt" | "unsupported">("granted");

  useEffect(() => {
    notificationPermission().then(setNotifPerm);
  }, []);

  useEffect(() => {
    if (!day) return;
    void maybeNotifyCalorieLimit({
      date: day.date,
      remainingKcal: day.remainingKcal,
      alertTriggered: day.alertTriggered,
      enabled: day.settings.calorieAlertEnabled,
    });
  }, [day]);

  const usedPct =
    day && day.targets.adjustedKcal > 0
      ? Math.min(100, Math.round((day.totals.kcal / day.targets.adjustedKcal) * 100))
      : 0;

  return (
    <section className="space-y-4 pt-2 pb-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Today</h1>
        {me.data && <span className="text-xs text-rock">{me.data.email}</span>}
      </div>

      {me.isError && (
        <Card className="text-sm text-ember">
          Couldn't reach the API. Are you signed in through Cloudflare Access?
        </Card>
      )}

      {day && (
        <>
          <Card className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs uppercase tracking-wide text-rock">Calories today</p>
                <p className="text-xs text-rock">
                  {usedPct}% of {day.targets.adjustedKcal} kcal target
                </p>
              </div>
              <Link to="/food">
                <Button className="min-h-9 px-3 text-xs">+ Log meal</Button>
              </Link>
            </div>

            <CalorieGauge
              consumedKcal={day.totals.kcal}
              targetKcal={day.targets.adjustedKcal}
              alertTriggered={day.alertTriggered}
            />

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-black/10 pt-2.5 text-xs text-rock dark:border-white/10">
              <span>
                Goal {day.targets.baseKcal} + Workouts {day.targets.workoutCreditKcal}
              </span>
              <span>
                P {Math.round(day.totals.proteinG)}/{day.targets.macros.proteinG}g · C {Math.round(day.totals.carbsG)}/
                {day.targets.macros.carbsG}g · F {Math.round(day.totals.fatG)}/{day.targets.macros.fatG}g
              </span>
            </div>

            {day.recommendations[0] && (
              <div className="rounded-xl bg-black/[0.03] px-3 py-2 text-xs dark:bg-white/[0.04]">
                <span className="font-semibold">{day.recommendations[0].title}: </span>
                <span className="text-rock">{day.recommendations[0].body}</span>
              </div>
            )}

            {day.settings.calorieAlertEnabled && notifPerm === "prompt" && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-pine/20 bg-pine/[0.05] px-3 py-2 text-xs dark:border-emerald-400/20 dark:bg-emerald-400/[0.06]">
                <span className="text-neutral-800 dark:text-neutral-200">
                  Allow alerts when you get close to your daily calorie target?
                </span>
                <Button
                  variant="secondary"
                  className="min-h-8 shrink-0 px-2.5 text-xs"
                  onClick={async () => {
                    const ok = await requestNotificationPermission();
                    setNotifPerm(ok ? "granted" : "denied");
                  }}
                >
                  Allow
                </Button>
              </div>
            )}
          </Card>

          <StepsCard
            steps={day.steps}
            goal={day.settings.dailyStepGoal}
            restingHr={day.restingHr}
            updatedAt={day.stepsUpdatedAt}
          />

          {/* Today's synced workouts */}
          <Card className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">
                  Today's workouts {day.workouts.length > 0 ? `(${day.workouts.length})` : ""}
                </h2>
                {day.targets.workoutCreditKcal > 0 && (
                  <Badge tone="accent">+{day.targets.workoutCreditKcal} kcal</Badge>
                )}
              </div>
              {stravaStatus.data?.connected ? (
                <Button
                  variant="ghost"
                  className="min-h-8 px-2.5 text-xs"
                  disabled={syncStrava.isPending}
                  onClick={() => syncStrava.mutate()}
                >
                  {syncStrava.isPending ? "Syncing…" : "↻ Sync"}
                </Button>
              ) : (
                <Link to="/settings" className="text-xs font-medium text-pine hover:underline dark:text-emerald-300">
                  Connect Strava →
                </Link>
              )}
            </div>

            {day.workouts.length === 0 ? (
              <p className="text-xs text-rock">
                {stravaStatus.data?.connected
                  ? "No Strava workouts synced today yet. Tap Sync after finishing an activity."
                  : "Connect Strava in Settings so your workouts show up here and update your daily calorie target."}
              </p>
            ) : (
              <>
                <ul className="divide-y divide-black/10 dark:divide-white/10">
                  {day.workouts.map((w) => (
                    <li key={w.id} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="text-base leading-none" aria-hidden>
                          {sportIcon(w.sport)}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
                            {w.name}
                          </p>
                          <p className="text-[11px] text-rock">
                            {fmtDuration(w.movingTimeS)}
                            {w.distanceM >= 100 ? ` · ${(w.distanceM / 1000).toFixed(1)} km` : ""}
                            {w.source === "strava" ? " · Strava" : ""}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 text-xs font-semibold">
                        {w.estimated ? `~${w.kcal}` : w.kcal} kcal
                      </span>
                    </li>
                  ))}
                </ul>
                <p className="border-t border-black/10 pt-2 text-[11px] text-rock dark:border-white/10">
                  {day.targets.workoutKcal} kcal burned → +{day.targets.workoutCreditKcal} kcal added to today's budget ({day.settings.workoutEatBackPct}%)
                </p>
              </>
            )}

            {syncStrava.isError && <p className="text-xs text-ember">Strava sync failed: {syncStrava.error.message}</p>}
          </Card>

          {/* Today's logged meals summary */}
          <Card className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">
                Today's meals ({day.entries.length})
              </h2>
              <Link to="/food" className="text-xs font-medium text-pine hover:underline dark:text-emerald-300">
                View & log →
              </Link>
            </div>
            {day.entries.length === 0 ? (
              <p className="text-xs text-rock">
                No meals logged yet today. Tap <strong className="text-neutral-800 dark:text-neutral-200">+ Log meal</strong> to snap a photo, dictate, or repeat a past meal.
              </p>
            ) : (
              <ul className="divide-y divide-black/10 dark:divide-white/10">
                {day.entries.map((entry) => (
                  <li key={entry.id} className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
                    <div className="flex min-w-0 items-center gap-2">
                      {entry.meal && <Badge>{MEAL_LABELS[entry.meal]}</Badge>}
                      <span className="truncate text-xs text-neutral-800 dark:text-neutral-200">
                        {entry.description}
                      </span>
                    </div>
                    <span className="shrink-0 text-xs font-semibold">
                      {entry.status === "estimating" ? (
                        <span className="animate-pulse font-medium text-pine dark:text-emerald-300">Estimating…</span>
                      ) : entry.status === "needs_info" ? (
                        <Link to="/food" className="text-ember hover:underline">
                          Needs info
                        </Link>
                      ) : entry.status === "error" ? (
                        <Link to="/food" className="text-ember hover:underline">
                          Failed
                        </Link>
                      ) : (
                        `${Math.round(entry.kcal)} kcal`
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {day.weightTrend.weighInDue && (
            <Card className="flex items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-medium">
                  Weekly weigh-in check <Badge tone="warn">due</Badge>
                </div>
                <p className="text-xs text-rock">
                  Step on your Renpho scale or log a quick weigh-in so your weekly trend stays up to date.
                </p>
              </div>
              <Link to="/profile">
                <Button variant="secondary" className="min-h-9 shrink-0 px-3 text-xs">
                  Update
                </Button>
              </Link>
            </Card>
          )}

          {day.plannedToday.length > 0 && (
            <Card className="space-y-2">
              <h2 className="text-sm font-semibold">Planned today</h2>
              <ul className="space-y-1.5 text-xs">
                {day.plannedToday.map((w) => (
                  <li key={w.id} className="flex items-center justify-between">
                    <span className="font-medium">{w.title}</span>
                    <span className="text-rock">
                      {Math.round(w.durationMin)} min · {w.status}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}

      {aiUsage.data && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold">Gemini API usage</h2>
              <Badge>{aiUsage.data.model}</Badge>
            </div>
            <a
              href="https://aistudio.google.com/rate-limit"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-medium text-pine hover:underline dark:text-emerald-300"
            >
              Quotas ↗
            </a>
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] text-rock">Today (resets midnight PT)</div>
              <div className="font-semibold">
                {aiUsage.data.today.requests} req · {(aiUsage.data.today.totalTokens / 1000).toFixed(1)}k tok
              </div>
            </div>
            <div className="rounded-xl bg-black/[0.03] px-3 py-2 dark:bg-white/[0.04]">
              <div className="text-[11px] text-rock">Last 7 days</div>
              <div className="font-semibold">
                {aiUsage.data.last7Days.requests} req · {(aiUsage.data.last7Days.totalTokens / 1000).toFixed(1)}k tok
              </div>
            </div>
          </div>
          {aiUsage.data.today.rateLimited > 0 && (
            <p className="text-xs text-ember">
              Hit rate limit {aiUsage.data.today.rateLimited}× today — free-tier RPD resets at midnight Pacific Time.
            </p>
          )}
        </Card>
      )}
    </section>
  );
}
