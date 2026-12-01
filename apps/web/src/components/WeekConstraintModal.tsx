import { useMutation, useQueryClient } from "@tanstack/react-query";
import { WEEK_CONSTRAINT_TAGS, type WeekConstraintTag, type WeekDto } from "@trailblazer/shared";
import { useState } from "react";
import { api } from "../lib/api";
import { fmtDate } from "../lib/format";
import { Button, Field, inputClass, NumberInput, Toggle } from "./ui";

export const CONSTRAINT_LABELS: Record<WeekConstraintTag, string> = {
  busy: "Busy",
  travel: "Travel",
  recovery: "Recovery",
  injury: "Injury",
  race: "Race",
};

export function WeekConstraintModal({
  week,
  onClose,
}: {
  week: WeekDto;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [constraintTag, setConstraintTag] = useState<WeekConstraintTag | null>(week.constraintTag);
  const [maxHours, setMaxHours] = useState<number | null>(week.maxHours);
  const [constraintNote, setConstraintNote] = useState(week.constraintNote);
  const [targetHours, setTargetHours] = useState<number | null>(week.targetHours);
  const [targetVerticalM, setTargetVerticalM] = useState<number | null>(week.targetVerticalM);
  const [isRecovery, setIsRecovery] = useState(week.isRecovery);
  const [error, setError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () =>
      api(`/plan/weeks/${week.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          constraintTag,
          maxHours,
          constraintNote: constraintNote.trim(),
          targetHours: targetHours ?? week.targetHours,
          targetVerticalM: targetVerticalM ?? week.targetVerticalM,
          isRecovery,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["plan", "current"] });
      onClose();
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not update week"),
  });

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
      <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-4 shadow-xl dark:bg-neutral-900 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold">Edit Week {week.index + 1}</h3>
            <p className="text-xs text-rock">Week of {fmtDate(week.weekStart, { day: "numeric", month: "short" })}</p>
          </div>
          <button
            type="button"
            aria-label="Close"
            className="rounded-lg px-2 py-1 text-rock hover:bg-black/5"
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        <div className="space-y-1.5">
          <span className="text-sm font-medium">Week type / constraint</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setConstraintTag(null)}
              className={`min-h-9 rounded-full border px-3 text-xs font-medium transition ${
                constraintTag === null
                  ? "border-pine bg-pine/10 text-pine dark:border-emerald-300 dark:bg-emerald-300/15 dark:text-emerald-200"
                  : "border-black/15 text-rock dark:border-white/15"
              }`}
            >
              Normal
            </button>
            {WEEK_CONSTRAINT_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                onClick={() => {
                  setConstraintTag(tag);
                  if (tag === "recovery") setIsRecovery(true);
                }}
                className={`min-h-9 rounded-full border px-3 text-xs font-medium transition ${
                  constraintTag === tag
                    ? "border-pine bg-pine/10 text-pine dark:border-emerald-300 dark:bg-emerald-300/15 dark:text-emerald-200"
                    : "border-black/15 text-rock dark:border-white/15"
                }`}
              >
                {CONSTRAINT_LABELS[tag]}
              </button>
            ))}
          </div>
        </div>

        <Field label="Max hours cap (optional)" hint="Leave empty for no custom cap">
          <NumberInput
            value={maxHours}
            onChange={(v) => {
              setMaxHours(v);
              if (v !== null && (targetHours === null || targetHours > v)) {
                setTargetHours(v);
              }
            }}
            allowEmpty
            suffix="h"
          />
        </Field>

        <Field label="Constraint note" hint="e.g. Work trip Tue–Thu, gym treadmill only">
          <input
            type="text"
            className={inputClass}
            value={constraintNote}
            placeholder="Busy week — keep sessions short"
            onChange={(e) => setConstraintNote(e.target.value)}
          />
        </Field>

        <div className="grid grid-cols-2 gap-2">
          <Field label="Target hours">
            <NumberInput value={targetHours} onChange={setTargetHours} suffix="h" />
          </Field>
          <Field label="Target vertical">
            <NumberInput integer value={targetVerticalM} onChange={setTargetVerticalM} suffix="m" />
          </Field>
        </div>

        <Toggle
          checked={isRecovery}
          onChange={setIsRecovery}
          label="Recovery / deload week"
          description="Marks this week as a lighter recovery week"
        />

        {error && <p className="text-xs text-ember">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Button variant="ghost" className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button className="flex-1" disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save week"}
          </Button>
        </div>
      </div>
    </div>
  );
}
