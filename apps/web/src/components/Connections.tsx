import { useQueryClient } from "@tanstack/react-query";
import { connectStrava, useDisconnectStrava, useStravaStatus, useSyncStrava } from "../lib/strava";
import { HealthConnectCard } from "./HealthConnectCard";
import { Badge, Button } from "./ui";

function Row({ icon, name, children, badge }: { icon: string; name: string; badge?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl border border-black/10 bg-white p-3 dark:border-white/10 dark:bg-neutral-900">
      <span className="text-xl leading-none" aria-hidden>
        {icon}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          {name} {badge}
        </div>
        {children}
      </div>
    </div>
  );
}

/** Strava + Garmin connection rows. `returnPath` is where OAuth sends you back to. */
export function Connections({ returnPath }: { returnPath: string }) {
  const qc = useQueryClient();
  const status = useStravaStatus();
  const disconnect = useDisconnectStrava(() => qc.invalidateQueries({ queryKey: ["strava"] }));
  const syncStrava = useSyncStrava();
  const s = status.data;

  return (
    <div className="space-y-2">
      <Row icon="🟧" name="Strava" badge={s?.connected ? <Badge tone="accent">connected</Badge> : null}>
        {status.isPending ? (
          <p className="text-xs text-rock">Checking…</p>
        ) : !s?.configured ? (
          <p className="text-xs text-rock">
            Not set up yet: add <code>STRAVA_CLIENT_ID</code> and <code>STRAVA_CLIENT_SECRET</code> to <code>.dev.vars</code> (or as Worker
            secrets) and restart.
          </p>
        ) : s.connected ? (
          <div className="space-y-2">
            <p className="text-xs text-rock">
              {s.athlete?.firstname ? `Signed in as ${s.athlete.firstname}. ` : ""}Syncs workouts & calories automatically every hour and updates your Today calorie target.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" disabled={syncStrava.isPending} onClick={() => syncStrava.mutate()}>
                {syncStrava.isPending ? "Syncing…" : "Sync now"}
              </Button>
              <Button variant="ghost" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
                Disconnect
              </Button>
            </div>
            {syncStrava.isError && <p className="text-xs text-ember">Sync failed: {syncStrava.error.message}</p>}
            {syncStrava.data && (
              <p className="text-xs text-rock">Synced {syncStrava.data.synced} recent activities.</p>
            )}
            {!syncStrava.data && s.lastSyncAt && (
              <p className="text-xs text-rock">Last sync {new Date(s.lastSyncAt).toLocaleString()}.</p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-rock">Activities, workout calories, heart rate, and your current training load.</p>
            <Button variant="secondary" onClick={() => connectStrava(returnPath)}>
              Connect Strava
            </Button>
            {s?.callbackDomain && (
              <p className="text-[11px] text-rock">
                In Strava API settings, set Authorization Callback Domain to <code>{s.callbackDomain}</code>.
              </p>
            )}
          </div>
        )}
      </Row>
      <HealthConnectCard />
      <Row icon="⌚" name="Garmin watch" badge={<Badge>via Health Connect</Badge>}>
        <ol className="list-decimal space-y-1 pl-4 text-xs text-rock">
          <li>
            In <strong>Garmin Connect</strong> on your phone: <em>More → Settings → Connected Apps → Health Connect</em> and turn on <strong>Steps</strong>.
          </li>
          <li>
            In this Android app, tap <strong>Connect Health Connect</strong> above and allow <strong>Steps</strong>.
          </li>
          <li>
            Steps appear automatically on your <strong>Today</strong> screen (workouts come via Garmin → Strava).
          </li>
        </ol>
      </Row>
    </div>
  );
}
