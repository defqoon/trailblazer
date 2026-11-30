import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { fmtNumber } from "../lib/format";
import { connect, grantedTypes, isNativeApp, syncHealth } from "../lib/healthConnect";
import { Badge, Button, Card } from "./ui";

export function StepsCard({
  steps,
  goal,
  restingHr,
  updatedAt,
}: {
  steps: number | null;
  goal: number;
  restingHr: number | null;
  updatedAt: string | null;
}) {
  const qc = useQueryClient();
  const native = isNativeApp();

  const sync = useMutation({
    mutationFn: async () => {
      const granted = await grantedTypes();
      if (!granted.length) await connect();
      return syncHealth({ days: 7 });
    },
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["hc"] }),
        qc.invalidateQueries({ queryKey: ["health"] }),
        qc.invalidateQueries({ queryKey: ["nutrition"] }),
      ]),
  });

  const safeGoal = Math.max(1000, goal || 10000);
  const count = steps ?? 0;
  const pct = steps != null ? Math.round((count / safeGoal) * 100) : 0;
  const barPct = Math.min(100, pct);
  const goalReached = steps != null && count >= safeGoal;
  const remaining = Math.max(0, safeGoal - count);
  const surplus = Math.max(0, count - safeGoal);

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">Steps today</h2>
          {steps != null && (
            <Badge tone={goalReached ? "accent" : "neutral"}>
              {goalReached ? "Goal reached ✓" : `${pct}%`}
            </Badge>
          )}
        </div>
        {native ? (
          <Button
            variant="ghost"
            className="min-h-8 px-2.5 text-xs"
            disabled={sync.isPending}
            onClick={() => sync.mutate()}
          >
            {sync.isPending ? "Syncing…" : "↻ Sync"}
          </Button>
        ) : (
          <Link to="/settings" className="text-xs font-medium text-pine hover:underline dark:text-emerald-300">
            Garmin / HC →
          </Link>
        )}
      </div>

      {steps != null ? (
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold tabular-nums tracking-tight">{fmtNumber(count)}</span>
              <span className="text-xs text-rock">/ {fmtNumber(safeGoal)} steps</span>
            </div>
            <span className="text-xs text-rock">
              {goalReached
                ? surplus > 0
                  ? `+${fmtNumber(surplus)} over goal`
                  : "On target"
                : `${fmtNumber(remaining)} to go`}
            </span>
          </div>

          <div
            className="relative h-3 w-full overflow-hidden rounded-full bg-black/10 dark:bg-white/10"
            role="progressbar"
            aria-valuenow={count}
            aria-valuemin={0}
            aria-valuemax={safeGoal}
            aria-label="Daily steps progress"
          >
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                goalReached
                  ? "bg-emerald-600 dark:bg-emerald-400"
                  : "bg-pine dark:bg-emerald-300"
              }`}
              style={{ width: `${barPct}%` }}
            />
            {[25, 50, 75].map((tick) => (
              <span
                key={tick}
                aria-hidden
                className="pointer-events-none absolute top-0 bottom-0 w-px bg-white/40 dark:bg-black/30"
                style={{ left: `${tick}%` }}
              />
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-xs">
            <div className="flex items-center gap-1.5">
              <span aria-hidden>❤️</span>
              <span className="text-rock">Resting HR</span>
              <span className="font-semibold tabular-nums">
                {restingHr != null ? `${Math.round(restingHr)} bpm` : "–"}
              </span>
            </div>
            {updatedAt && (
              <span className="text-[11px] text-rock">
                Synced · {new Date(updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {restingHr != null && (
            <div className="flex items-center gap-1.5 text-xs">
              <span aria-hidden>❤️</span>
              <span className="text-rock">Resting HR</span>
              <span className="font-semibold tabular-nums">{Math.round(restingHr)} bpm</span>
            </div>
          )}
          <p className="text-xs text-rock">
            No steps synced for today yet.{" "}
            {native
              ? "Enable Garmin Connect → Health Connect on your phone and tap Sync above."
              : "Sync via Health Connect in the Android app to see your Garmin watch steps here."}
          </p>
        </div>
      )}

      {sync.isError && <p className="text-xs text-ember">Steps sync failed: {sync.error.message}</p>}
    </Card>
  );
}
