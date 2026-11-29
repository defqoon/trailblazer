import type { AthleteProfile, DexaScanDto, DexaScanValues } from "@trailblazer/shared";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { Badge, Button, Card, Field, inputClass, NumberInput } from "../components/ui";
import { localIsoDate } from "../lib/nutrition";
import {
  PROFILE_SKIP_KEY,
  useConfirmDexa,
  useCreateManualDexa,
  useDeleteDexa,
  useProfile,
  useSaveProfile,
  useUploadDexa,
} from "../lib/profile";

function DexaEditor({
  initial,
  title,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  initial: DexaScanValues;
  title: string;
  submitLabel: string;
  pending: boolean;
  error?: string | null;
  onSubmit: (v: DexaScanValues) => void;
  onCancel?: () => void;
}) {
  const [v, setV] = useState<DexaScanValues>(initial);

  useEffect(() => {
    setV(initial);
  }, [initial]);

  const set = <K extends keyof DexaScanValues>(k: K, val: DexaScanValues[K]) =>
    setV((prev) => ({ ...prev, [k]: val }));

  return (
    <div className="space-y-3 rounded-xl border border-pine/20 bg-pine/[0.03] p-3 dark:border-emerald-400/20 dark:bg-emerald-400/[0.04]">
      <div className="flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-pine dark:text-emerald-200">{title}</h3>
        {onCancel && (
          <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={onCancel}>
            Cancel
          </Button>
        )}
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
        <Field label="RMR / BMR (optional)" hint="Directly from your DEXA report, if printed.">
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
        <Field label="BMD T-score (optional)">
          <NumberInput
            value={v.boneDensityTScore ?? null}
            onChange={(x) => set("boneDensityTScore", x)}
            allowEmpty
          />
        </Field>
      </div>

      {error && <p className="text-xs text-ember">{error}</p>}

      <div className="flex justify-end">
        <Button disabled={pending || !v.scanDate} onClick={() => onSubmit(v)}>
          {pending ? "Saving…" : submitLabel}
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
  const uploadDexa = useUploadDexa();
  const confirmDexa = useConfirmDexa();
  const createManualDexa = useCreateManualDexa();
  const deleteDexa = useDeleteDexa();

  const data = profileQuery.data;
  const isOnboarding = params.get("onboarding") === "1" || (data != null && !data.completed);

  const [age, setAge] = useState<number | null>(35);
  const [sex, setSex] = useState<AthleteProfile["sex"]>("unspecified");
  const [weightKg, setWeightKg] = useState<number | null>(70);
  const [heightCm, setHeightCm] = useState<number | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [reviewScan, setReviewScan] = useState<DexaScanDto | null>(null);
  const [showManualDexa, setShowManualDexa] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!data || initialized) return;
    if (data.profile) {
      setAge(data.profile.age);
      setSex(data.profile.sex);
      setWeightKg(data.profile.weightKg);
      setHeightCm(data.profile.heightCm ?? null);
    } else if (data.latestScaleWeightKg) {
      setWeightKg(data.latestScaleWeightKg);
    }
    const pendingReview = data.dexaScans.find((s) => s.status === "review") ?? null;
    if (pendingReview) setReviewScan(pendingReview);
    setInitialized(true);
  }, [data, initialized]);

  const handleSave = async () => {
    if (!age || age < 14 || age > 90 || !weightKg || weightKg < 30 || weightKg > 250) return;
    await saveProfile.mutateAsync({
      age,
      sex,
      weightKg,
      heightCm: heightCm ?? null,
    });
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

  const handleDexaFile = async (file: File) => {
    setShowManualDexa(false);
    const { scan } = await uploadDexa.mutateAsync(file);
    setReviewScan(scan);
  };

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
          <Card className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">About you</h2>
              {data.completed && <Badge tone="accent">saved</Badge>}
            </div>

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
                    : "Used for calorie & macro targets."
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

              <Field label="Height" hint="Improves baseline BMR when no DEXA scan is uploaded.">
                <NumberInput value={heightCm} onChange={setHeightCm} suffix="cm" allowEmpty integer />
              </Field>
            </div>

            {saveProfile.isError && <p className="text-xs text-ember">{saveProfile.error.message}</p>}
            {savedToast && <p className="text-xs text-moss dark:text-emerald-300">Profile saved.</p>}

            <div className="flex justify-end">
              <Button
                disabled={saveProfile.isPending || !age || age < 14 || age > 90 || !weightKg || weightKg < 30}
                onClick={handleSave}
              >
                {saveProfile.isPending
                  ? "Saving…"
                  : params.get("onboarding") === "1"
                    ? "Save & continue"
                    : "Save profile"}
              </Button>
            </div>
          </Card>

          {/* DEXA Scan Upload & History */}
          <Card className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold">DEXA scan</h2>
                <p className="text-xs text-rock">
                  Upload a DEXA PDF or photo — Gemini reads your lean mass, body fat, and RMR/BMR to power your daily
                  calorie targets.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                variant="secondary"
                className="min-h-10 px-3 text-xs"
                disabled={uploadDexa.isPending}
                onClick={() => fileRef.current?.click()}
              >
                {uploadDexa.isPending ? "Extracting DEXA…" : "📄 Upload DEXA PDF / photo"}
              </Button>
              <Button
                variant="ghost"
                className="min-h-10 px-3 text-xs"
                onClick={() => {
                  setReviewScan(null);
                  setShowManualDexa((s) => !s);
                }}
              >
                {showManualDexa ? "Cancel manual entry" : "Enter manually"}
              </Button>
              <input
                ref={fileRef}
                type="file"
                accept="application/pdf,image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleDexaFile(f);
                  e.target.value = "";
                }}
              />
            </div>

            {uploadDexa.isError && <p className="text-xs text-ember">{uploadDexa.error.message}</p>}

            {reviewScan && (
              <DexaEditor
                title="Review extracted DEXA values"
                submitLabel="Confirm scan"
                pending={confirmDexa.isPending}
                error={confirmDexa.isError ? confirmDexa.error.message : null}
                initial={{
                  scanDate: reviewScan.scanDate,
                  totalFatPct: reviewScan.totalFatPct,
                  fatMassKg: reviewScan.fatMassKg,
                  leanMassKg: reviewScan.leanMassKg,
                  boneMassKg: reviewScan.boneMassKg,
                  visceralFatG: reviewScan.visceralFatG,
                  boneDensityTScore: reviewScan.boneDensityTScore,
                  bmrKcal: reviewScan.bmrKcal,
                }}
                onCancel={() => setReviewScan(null)}
                onSubmit={async (values) => {
                  await confirmDexa.mutateAsync({ id: reviewScan.id, values });
                  setReviewScan(null);
                }}
              />
            )}

            {showManualDexa && (
              <DexaEditor
                title="Enter DEXA scan manually"
                submitLabel="Save DEXA scan"
                pending={createManualDexa.isPending}
                error={createManualDexa.isError ? createManualDexa.error.message : null}
                initial={{ scanDate: localIsoDate() }}
                onCancel={() => setShowManualDexa(false)}
                onSubmit={async (values) => {
                  await createManualDexa.mutateAsync(values);
                  setShowManualDexa(false);
                }}
              />
            )}

            {data.dexaScans.length > 0 && (
              <ul className="divide-y divide-black/10 border-t border-black/10 pt-2 dark:divide-white/10 dark:border-white/10">
                {data.dexaScans.map((scan) => (
                  <li key={scan.id} className="flex items-start justify-between gap-2 py-2">
                    <div className="space-y-0.5 text-xs">
                      <div className="flex items-center gap-2 font-medium">
                        <span>{scan.scanDate}</span>
                        <Badge tone={scan.status === "confirmed" ? "accent" : "warn"}>{scan.status}</Badge>
                      </div>
                      <p className="text-rock">
                        {[
                          scan.leanMassKg != null ? `Lean ${scan.leanMassKg} kg` : null,
                          scan.totalFatPct != null ? `Fat ${scan.totalFatPct}%` : null,
                          scan.bmrKcal != null ? `RMR ${Math.round(scan.bmrKcal)} kcal` : null,
                          scan.visceralFatG != null ? `VAT ${Math.round(scan.visceralFatG)} g` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ") || "No metrics recorded"}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      {scan.status === "review" && (
                        <Button
                          variant="secondary"
                          className="min-h-8 px-2.5 text-xs"
                          onClick={() => setReviewScan(scan)}
                        >
                          Review
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        className="min-h-8 px-2 text-xs text-rock hover:text-ember"
                        disabled={deleteDexa.isPending}
                        onClick={() => {
                          if (reviewScan?.id === scan.id) setReviewScan(null);
                          deleteDexa.mutate(scan.id);
                        }}
                        aria-label="Delete DEXA scan"
                      >
                        ✕
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </section>
  );
}
