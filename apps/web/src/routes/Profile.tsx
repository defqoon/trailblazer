import type { AthleteProfile, DexaScanValues } from "@trailblazer/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Badge, Button, Card, Field, inputClass, NumberInput } from "../components/ui";
import { localIsoDate } from "../lib/nutrition";
import {
  PROFILE_SKIP_KEY,
  useCreateManualDexa,
  useDeleteDexa,
  useImportBodySpecLink,
  useProfile,
  useSaveProfile,
  useUploadAvatar,
} from "../lib/profile";

const SEX_LABELS: Record<AthleteProfile["sex"], string> = {
  male: "Male",
  female: "Female",
  unspecified: "Prefer not to say",
};

const SOURCE_LABELS: Record<string, string> = {
  health_connect: "Health Connect",
  renpho_csv: "Renpho CSV",
  renpho: "Renpho",
  manual: "Manual",
};

function MetricTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-black/[0.03] px-3 py-2.5 dark:bg-white/[0.04]">
      <div className="text-[11px] text-rock">{label}</div>
      <div className="text-sm font-semibold">{value}</div>
    </div>
  );
}

function DexaManualEditor({
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  pending: boolean;
  error?: string | null;
  onSubmit: (v: DexaScanValues) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState<DexaScanValues>({ scanDate: localIsoDate() });
  const set = <K extends keyof DexaScanValues>(k: K, val: DexaScanValues[K]) =>
    setV((prev) => ({ ...prev, [k]: val }));

  return (
    <div className="space-y-3 rounded-xl border border-pine/20 bg-pine/[0.03] p-3 dark:border-emerald-400/20 dark:bg-emerald-400/[0.04]">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-pine dark:text-emerald-200">
          Enter DEXA scan manually
        </h3>
        <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={onCancel}>
          Cancel
        </Button>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        <Field label="Scan date">
          <input
            type="date"
            className={inputClass}
            max={localIsoDate()}
            value={v.scanDate}
            onChange={(e) => set("scanDate", e.target.value)}
          />
        </Field>
        <Field label="RMR / BMR">
          <NumberInput value={v.bmrKcal ?? null} onChange={(x) => set("bmrKcal", x)} suffix="kcal" allowEmpty integer />
        </Field>
        <Field label="Lean mass">
          <NumberInput value={v.leanMassKg ?? null} onChange={(x) => set("leanMassKg", x)} suffix="kg" allowEmpty />
        </Field>
        <Field label="Body fat %">
          <NumberInput value={v.totalFatPct ?? null} onChange={(x) => set("totalFatPct", x)} suffix="%" allowEmpty />
        </Field>
        <Field label="Fat mass">
          <NumberInput value={v.fatMassKg ?? null} onChange={(x) => set("fatMassKg", x)} suffix="kg" allowEmpty />
        </Field>
        <Field label="Bone mass">
          <NumberInput value={v.boneMassKg ?? null} onChange={(x) => set("boneMassKg", x)} suffix="kg" allowEmpty />
        </Field>
        <Field label="Visceral fat (optional)">
          <NumberInput
            value={v.visceralFatG ?? null}
            onChange={(x) => set("visceralFatG", x)}
            suffix="g"
            allowEmpty
            integer
          />
        </Field>
      </div>

      {error && <p className="text-xs text-ember">{error}</p>}

      <div className="flex justify-end">
        <Button disabled={pending || !v.scanDate} onClick={() => onSubmit(v)}>
          {pending ? "Saving…" : "Save DEXA scan"}
        </Button>
      </div>
    </div>
  );
}

export function ProfilePage() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const profileQuery = useProfile();
  const saveProfile = useSaveProfile();
  const uploadAvatar = useUploadAvatar();
  const importLink = useImportBodySpecLink();
  const createManualDexa = useCreateManualDexa();
  const deleteDexa = useDeleteDexa();

  const data = profileQuery.data;
  const isOnboarding = params.get("onboarding") === "1" || (data != null && !data.completed);

  const [editing, setEditing] = useState(false);
  const [age, setAge] = useState<number | null>(35);
  const [sex, setSex] = useState<AthleteProfile["sex"]>("unspecified");
  const [weightKg, setWeightKg] = useState<number | null>(70);
  const [heightCm, setHeightCm] = useState<number | null>(null);
  const [bodyFatPct, setBodyFatPct] = useState<number | null>(null);
  const [savedToast, setSavedToast] = useState(false);

  const [bodyspecUrl, setBodyspecUrl] = useState("");
  const [importSuccess, setImportSuccess] = useState<string | null>(null);
  const [showManualDexa, setShowManualDexa] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!data || editing) return;
    if (data.profile) {
      setAge(data.profile.age);
      setSex(data.profile.sex);
      setWeightKg(data.profile.weightKg);
      setHeightCm(data.profile.heightCm ?? null);
      setBodyFatPct(data.profile.bodyFatPct ?? null);
    } else {
      if (data.latestScaleWeightKg) setWeightKg(data.latestScaleWeightKg);
      if (data.latestScaleFatPct) setBodyFatPct(data.latestScaleFatPct);
    }
    if (!data.completed) setEditing(true);
  }, [data, editing]);

  const startEditing = () => {
    if (data?.profile) {
      setAge(data.profile.age);
      setSex(data.profile.sex);
      setWeightKg(data.profile.weightKg);
      setHeightCm(data.profile.heightCm ?? null);
      setBodyFatPct(data.profile.bodyFatPct ?? null);
    }
    setEditing(true);
  };

  const handleSave = async () => {
    if (!age || age < 14 || age > 90 || !weightKg || weightKg < 30 || weightKg > 250) return;
    await saveProfile.mutateAsync({
      age,
      sex,
      weightKg,
      heightCm: heightCm ?? null,
      bodyFatPct: bodyFatPct ?? null,
    });
    setEditing(false);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2500);
    if (params.get("onboarding") === "1") {
      navigate("/", { replace: true });
    }
  };

  const handleSkipOnboarding = () => {
    try {
      sessionStorage.setItem(PROFILE_SKIP_KEY, "1");
    } catch {
      /* ignore */
    }
    navigate("/", { replace: true });
  };

  const handleImportBodySpec = async () => {
    if (!bodyspecUrl.trim()) return;
    setImportSuccess(null);
    const res = await importLink.mutateAsync(bodyspecUrl.trim());
    setBodyspecUrl("");
    setImportSuccess(
      `Imported ${res.imported} DEXA scan${res.imported === 1 ? "" : "s"} and updated your RMR, weight, and body fat %.`,
    );
  };

  const avatarKey = data?.profile?.avatarKey ?? null;
  const p = data?.profile;
  const latestDexa = data?.dexaScans[0] ?? null;
  const latestScale = data?.latestScale ?? null;

  return (
    <section className="space-y-4 pt-2 pb-6">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold">{isOnboarding ? "Set up your profile" : "Profile"}</h1>
          {isOnboarding && (
            <p className="text-xs text-rock">
              Used across your training plan and daily calorie targets — you can update this anytime.
            </p>
          )}
        </div>
        {isOnboarding && (
          <Button variant="ghost" className="min-h-9 px-3 text-xs" onClick={handleSkipOnboarding}>
            Skip for now
          </Button>
        )}
      </div>

      {profileQuery.isPending && <Card className="text-sm text-rock">Loading profile…</Card>}
      {profileQuery.isError && <Card className="text-sm text-ember">{profileQuery.error.message}</Card>}

      {data && (
        <>
          {/* Profile Picture */}
          <div className="flex flex-col items-center gap-2 py-2">
            <button
              type="button"
              onClick={() => avatarInputRef.current?.click()}
              disabled={uploadAvatar.isPending}
              className="group relative flex h-24 w-24 items-center justify-center overflow-hidden rounded-full border-2 border-pine/20 bg-pine/10 text-3xl text-pine shadow-sm transition hover:border-pine dark:border-emerald-300/30 dark:bg-emerald-300/10 dark:text-emerald-200"
              aria-label="Change profile picture"
            >
              {avatarKey ? (
                <img
                  src={`/api/profile/avatar?v=${encodeURIComponent(avatarKey)}`}
                  alt="Profile"
                  className="h-full w-full object-cover"
                />
              ) : (
                <span aria-hidden>◉</span>
              )}
              <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-[10px] font-medium text-white opacity-90 transition group-hover:opacity-100">
                {uploadAvatar.isPending ? "Saving…" : avatarKey ? "Change" : "Add photo"}
              </span>
            </button>
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) uploadAvatar.mutate(f);
                e.target.value = "";
              }}
            />
            {uploadAvatar.isError && <p className="text-xs text-ember">{uploadAvatar.error.message}</p>}
          </div>

          {/* About You Section */}
          <Card className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold">About you</h2>
                {savedToast && <Badge tone="accent">saved</Badge>}
              </div>
              {!editing && data.completed && (
                <Button variant="secondary" className="min-h-8 px-3 text-xs" onClick={startEditing}>
                  Edit
                </Button>
              )}
            </div>

            {!editing && p ? (
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                <MetricTile label="Gender" value={SEX_LABELS[p.sex]} />
                <MetricTile label="Age" value={`${p.age} yrs`} />
                <MetricTile label="Weight" value={`${p.weightKg} kg`} />
                <MetricTile label="Height" value={p.heightCm != null ? `${p.heightCm} cm` : "—"} />
                <MetricTile label="Body fat" value={p.bodyFatPct != null ? `${p.bodyFatPct}%` : "—"} />
                <MetricTile
                  label="RMR (Cunningham)"
                  value={latestDexa?.bmrKcal != null ? `${Math.round(latestDexa.bmrKcal)} kcal` : "—"}
                />
              </div>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Gender">
                    <select
                      className={inputClass}
                      value={sex}
                      onChange={(e) => setSex(e.target.value as AthleteProfile["sex"])}
                    >
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="unspecified">Prefer not to say</option>
                    </select>
                  </Field>

                  <Field label="Age">
                    <NumberInput value={age} onChange={setAge} suffix="yrs" integer />
                  </Field>

                  <Field
                    label="Weight"
                    hint={
                      data.latestScaleWeightKg && data.latestScaleWeightKg !== weightKg
                        ? `Latest scale reading: ${data.latestScaleWeightKg} kg`
                        : "Updates automatically when you import a BodySpec DEXA link."
                    }
                  >
                    <div className="flex items-center gap-2">
                      <div className="flex-1">
                        <NumberInput value={weightKg} onChange={setWeightKg} suffix="kg" />
                      </div>
                      {data.latestScaleWeightKg && data.latestScaleWeightKg !== weightKg && (
                        <Button
                          variant="secondary"
                          className="min-h-11 shrink-0 px-3 text-xs"
                          onClick={() => setWeightKg(data.latestScaleWeightKg)}
                        >
                          Use {data.latestScaleWeightKg}
                        </Button>
                      )}
                    </div>
                  </Field>

                  <Field label="Height" hint="Improves baseline BMR when no DEXA scan is imported.">
                    <NumberInput value={heightCm} onChange={setHeightCm} suffix="cm" allowEmpty integer />
                  </Field>

                  <Field
                    label="Body fat %"
                    hint={
                      data.latestScaleFatPct && data.latestScaleFatPct !== bodyFatPct
                        ? `Latest scale reading: ${data.latestScaleFatPct}%`
                        : "Updates automatically when you import a BodySpec DEXA link."
                    }
                  >
                    <div className="flex items-center gap-2">
                      <div className="flex-1">
                        <NumberInput value={bodyFatPct} onChange={setBodyFatPct} suffix="%" allowEmpty />
                      </div>
                      {data.latestScaleFatPct && data.latestScaleFatPct !== bodyFatPct && (
                        <Button
                          variant="secondary"
                          className="min-h-11 shrink-0 px-3 text-xs"
                          onClick={() => setBodyFatPct(data.latestScaleFatPct)}
                        >
                          Use {data.latestScaleFatPct}%
                        </Button>
                      )}
                    </div>
                  </Field>
                </div>

                {saveProfile.isError && <p className="text-xs text-ember">{saveProfile.error.message}</p>}

                <div className="flex justify-end gap-2">
                  {data.completed && (
                    <Button variant="ghost" onClick={() => setEditing(false)}>
                      Cancel
                    </Button>
                  )}
                  <Button
                    disabled={saveProfile.isPending || !age || age < 14 || age > 90 || !weightKg || weightKg < 30}
                    onClick={handleSave}
                  >
                    {saveProfile.isPending
                      ? "Saving…"
                      : params.get("onboarding") === "1"
                        ? "Save & continue"
                        : "Save"}
                  </Button>
                </div>
              </>
            )}
          </Card>

          {/* Latest Body Composition: DEXA vs Renpho Scale */}
          <div className="grid gap-3 sm:grid-cols-2">
            <Card className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">Latest DEXA scan</h2>
                  <p className="text-xs text-rock">
                    {latestDexa ? `Scanned ${latestDexa.scanDate}` : "No DEXA scan imported yet"}
                  </p>
                </div>
                {latestDexa?.sourceUrl && (
                  <a
                    href={latestDexa.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="rounded-lg border border-black/15 px-2.5 py-1 text-xs font-medium hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/5"
                  >
                    Open report ↗
                  </a>
                )}
              </div>

              {latestDexa ? (
                <div className="grid grid-cols-2 gap-2">
                  <MetricTile label="Weight" value={latestDexa.weightKg != null ? `${latestDexa.weightKg} kg` : "—"} />
                  <MetricTile
                    label="Body fat"
                    value={latestDexa.totalFatPct != null ? `${latestDexa.totalFatPct}%` : "—"}
                  />
                  <MetricTile
                    label="Lean mass"
                    value={latestDexa.leanMassKg != null ? `${latestDexa.leanMassKg} kg` : "—"}
                  />
                  <MetricTile
                    label="RMR"
                    value={latestDexa.bmrKcal != null ? `${Math.round(latestDexa.bmrKcal)} kcal` : "—"}
                  />
                  <MetricTile
                    label="Fat mass"
                    value={latestDexa.fatMassKg != null ? `${latestDexa.fatMassKg} kg` : "—"}
                  />
                  <MetricTile
                    label="Visceral fat"
                    value={latestDexa.visceralFatG != null ? `${Math.round(latestDexa.visceralFatG)} g` : "—"}
                  />
                </div>
              ) : (
                <p className="text-xs text-rock">
                  Paste your BodySpec shared link below to import exact RMR, lean mass, fat %, and visceral fat.
                </p>
              )}
            </Card>

            <Card className="space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold">Latest Renpho scale</h2>
                  <p className="text-xs text-rock">
                    {latestScale
                      ? `Measured ${latestScale.measuredAt.slice(0, 10)}`
                      : "No scale weigh-ins synced yet"}
                  </p>
                </div>
                {latestScale && <Badge>{SOURCE_LABELS[latestScale.source] ?? latestScale.source}</Badge>}
              </div>

              {latestScale ? (
                <div className="grid grid-cols-2 gap-2">
                  <MetricTile label="Weight" value={`${latestScale.weightKg} kg`} />
                  <MetricTile
                    label="Body fat"
                    value={latestScale.fatPct != null ? `${latestScale.fatPct}%` : "—"}
                  />
                  {latestScale.muscleKg != null && (
                    <MetricTile label="Muscle mass" value={`${latestScale.muscleKg} kg`} />
                  )}
                  {latestScale.bmrKcal != null && (
                    <MetricTile label="Scale BMR" value={`${Math.round(latestScale.bmrKcal)} kcal`} />
                  )}
                </div>
              ) : (
                <p className="text-xs text-rock">
                  Connect Renpho → Health Connect in Settings (or import a Renpho CSV on the Food tab) to keep weight
                  up to date automatically.
                </p>
              )}
            </Card>
          </div>

          {/* Import BodySpec Shared DEXA Link */}
          <Card className="space-y-3">
            <div>
              <h2 className="text-sm font-semibold">Import BodySpec DEXA link</h2>
              <p className="text-xs text-rock">
                Paste a BodySpec shared DEXA link — updates your Cunningham RMR, weight, body fat %, and saves full scan
                history for Trends.
              </p>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="url"
                className={`${inputClass} flex-1 text-sm`}
                placeholder="https://www.bodyspec.com/shared-dexa/..."
                value={bodyspecUrl}
                onChange={(e) => setBodyspecUrl(e.target.value)}
              />
              <Button
                className="shrink-0"
                disabled={importLink.isPending || !bodyspecUrl.trim()}
                onClick={handleImportBodySpec}
              >
                {importLink.isPending ? "Importing…" : "Import scan"}
              </Button>
            </div>

            {importSuccess && <p className="text-xs text-moss dark:text-emerald-300">{importSuccess}</p>}
            {importLink.isError && <p className="text-xs text-ember">{importLink.error.message}</p>}

            <div>
              <Button
                variant="ghost"
                className="min-h-8 px-2 text-xs"
                onClick={() => setShowManualDexa((s) => !s)}
              >
                {showManualDexa ? "Hide manual entry" : "Or enter a DEXA scan manually"}
              </Button>
            </div>

            {showManualDexa && (
              <DexaManualEditor
                pending={createManualDexa.isPending}
                error={createManualDexa.isError ? createManualDexa.error.message : null}
                onCancel={() => setShowManualDexa(false)}
                onSubmit={async (values) => {
                  await createManualDexa.mutateAsync(values);
                  setShowManualDexa(false);
                }}
              />
            )}

            {data.dexaScans.length > 0 && (
              <div className="space-y-1.5 border-t border-black/10 pt-3 dark:border-white/10">
                <div className="text-xs font-medium text-rock">
                  Saved DEXA history ({data.dexaScans.length} scan{data.dexaScans.length === 1 ? "" : "s"})
                </div>
                <ul className="divide-y divide-black/10 dark:divide-white/10">
                  {data.dexaScans.map((scan) => (
                    <li key={scan.id} className="flex items-start justify-between gap-2 py-2">
                      <div className="space-y-0.5 text-xs">
                        <div className="flex items-center gap-2 font-medium">
                          <span>{scan.scanDate}</span>
                          {scan.sourceUrl && <Badge tone="accent">BodySpec</Badge>}
                        </div>
                        <p className="text-rock">
                          {[
                            scan.weightKg != null ? `${scan.weightKg} kg` : null,
                            scan.totalFatPct != null ? `Fat ${scan.totalFatPct}%` : null,
                            scan.leanMassKg != null ? `Lean ${scan.leanMassKg} kg` : null,
                            scan.bmrKcal != null ? `RMR ${Math.round(scan.bmrKcal)} kcal` : null,
                          ]
                            .filter(Boolean)
                            .join(" · ") || "No metrics recorded"}
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        {scan.sourceUrl && (
                          <a
                            href={scan.sourceUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-lg px-2 py-1 text-xs text-pine hover:bg-black/5 dark:text-emerald-200 dark:hover:bg-white/5"
                          >
                            Open ↗
                          </a>
                        )}
                        <Button
                          variant="ghost"
                          className="min-h-8 px-2 text-xs text-rock hover:text-ember"
                          disabled={deleteDexa.isPending}
                          onClick={() => deleteDexa.mutate(scan.id)}
                          aria-label="Delete DEXA scan"
                        >
                          ✕
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </Card>
        </>
      )}
    </section>
  );
}
