import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  SPORT_LABELS,
  SPORTS,
  WORKOUT_TYPES,
  type Sport,
  type WorkoutDto,
  type WorkoutStep,
  type WorkoutType,
} from "@trailblazer/shared";
import { useState } from "react";
import { api } from "../lib/api";
import { Button, Field, inputClass, NumberInput, Toggle } from "./ui";

const TYPE_LABELS: Record<WorkoutType, string> = {
  easy: "Easy aerobic",
  long: "Long session",
  back_to_back: "Back-to-back",
  vert_intervals: "Uphill / vert intervals",
  tempo: "Tempo / threshold",
  downhill: "Downhill repeats",
  strides: "Strides / hill sprints",
  simulation: "Race simulation",
  strength: "Strength",
  mobility: "Mobility / rehab",
  activity: "Other activity",
  recovery: "Recovery",
  race: "Race",
};

export function WorkoutEditorModal({
  mode,
  weekId,
  initialDate,
  minDate,
  maxDate,
  workout,
  onClose,
}: {
  mode: "create" | "edit";
  weekId: number;
  initialDate: string;
  minDate: string;
  maxDate: string;
  workout?: WorkoutDto;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [date, setDate] = useState(workout?.date ?? initialDate);
  const [title, setTitle] = useState(workout?.title ?? "");
  const [sport, setSport] = useState<Sport>(workout?.sport ?? "trail_run");
  const [type, setType] = useState<WorkoutType>(workout?.type ?? "easy");
  const [durationMin, setDurationMin] = useState<number | null>(workout?.durationMin ?? 45);
  const [verticalM, setVerticalM] = useState<number | null>(workout?.verticalM ?? null);
  const [distanceKm, setDistanceKm] = useState<number | null>(workout?.distanceKm ?? null);
  const [intensity, setIntensity] = useState(workout?.intensity ?? "Z2");
  const [keySession, setKeySession] = useState(workout?.key ?? false);
  const [description, setDescription] = useState(workout?.description ?? "");
  const [steps, setSteps] = useState<WorkoutStep[]>(workout?.steps ?? []);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        date,
        title: title.trim() || TYPE_LABELS[type],
        sport,
        type,
        durationMin: Math.max(5, durationMin ?? 30),
        verticalM: verticalM ?? null,
        distanceKm: distanceKm ?? null,
        intensity: intensity.trim() || null,
        key: keySession,
        description: description.trim(),
        steps: steps.filter((s) => s.label.trim().length > 0),
      };
      if (mode === "edit" && workout) {
        return api<WorkoutDto>(`/workouts/${workout.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      return api<WorkoutDto>(`/plan/weeks/${weekId}/workouts`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["plan", "current"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save workout"),
  });

  function addStep() {
    setSteps([...steps, { label: "", durationMin: 15, intensity: "Z2" }]);
  }

  function updateStep(index: number, patch: Partial<WorkoutStep>) {
    setSteps(steps.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function removeStep(index: number) {
    setSteps(steps.filter((_, i) => i !== index));
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-4 shadow-xl dark:bg-neutral-900 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">{mode === "edit" ? "Edit workout" : "Add workout"}</h3>
          <button
            type="button"
            aria-label="Close"
            className="rounded-lg px-2 py-1 text-rock hover:bg-black/5"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <Field label="Title">
          <input
            type="text"
            className={inputClass}
            value={title}
            placeholder="Easy trail run"
            onChange={(e) => setTitle(e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Date">
            <input
              type="date"
              className={inputClass}
              value={date}
              min={minDate}
              max={maxDate}
              onChange={(e) => setDate(e.target.value)}
            />
          </Field>
          <Field label="Duration">
            <NumberInput integer value={durationMin} onChange={setDurationMin} suffix="min" />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Sport">
            <select className={inputClass} value={sport} onChange={(e) => setSport(e.target.value as Sport)}>
              {SPORTS.map((s) => (
                <option key={s} value={s}>
                  {SPORT_LABELS[s]}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Type">
            <select className={inputClass} value={type} onChange={(e) => setType(e.target.value as WorkoutType)}>
              {WORKOUT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="grid grid-cols-3 gap-2">
          <Field label="Vertical">
            <NumberInput integer allowEmpty value={verticalM} onChange={setVerticalM} suffix="m" />
          </Field>
          <Field label="Distance">
            <NumberInput allowEmpty value={distanceKm} onChange={setDistanceKm} suffix="km" />
          </Field>
          <Field label="Intensity">
            <input
              type="text"
              className={inputClass}
              value={intensity}
              placeholder="Z2"
              onChange={(e) => setIntensity(e.target.value)}
            />
          </Field>
        </div>

        <Field label="Description">
          <textarea
            rows={2}
            className={`${inputClass} py-2`}
            value={description}
            placeholder="Focus on smooth cadence and easy effort."
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>

        <Toggle
          checked={keySession}
          onChange={setKeySession}
          label="Key session"
          description="Highlight as a priority workout for the week"
        />

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium">Steps</span>
            <button type="button" className="text-xs font-medium text-pine" onClick={addStep}>
              + Add step
            </button>
          </div>
          {steps.map((s, i) => (
            <div key={i} className="rounded-xl border border-black/10 p-2.5 space-y-2 dark:border-white/10">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  className={`${inputClass} min-h-9 text-sm`}
                  placeholder="Step label (e.g. Warm-up)"
                  value={s.label}
                  onChange={(e) => updateStep(i, { label: e.target.value })}
                />
                <button
                  type="button"
                  aria-label="Remove step"
                  className="px-2 text-xs text-ember"
                  onClick={() => removeStep(i)}
                >
                  ✕
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <NumberInput
                  integer
                  allowEmpty
                  value={s.durationMin}
                  onChange={(v) => updateStep(i, { durationMin: v })}
                  suffix="min"
                  ariaLabel="Step duration"
                />
                <input
                  type="text"
                  className={`${inputClass} min-h-9 text-sm`}
                  placeholder="Intensity (e.g. Z2)"
                  value={s.intensity}
                  onChange={(e) => updateStep(i, { intensity: e.target.value })}
                />
              </div>
            </div>
          ))}
        </div>

        {error && <p className="text-xs text-ember">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Button variant="ghost" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button className="flex-1" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : mode === "edit" ? "Save changes" : "Add workout"}
          </Button>
        </div>
      </div>
    </div>
  );
}
