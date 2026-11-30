import type { FoodClarificationTurn, FoodEntryDto, MealType } from "@trailblazer/shared";
import { useState } from "react";
import { useAcceptFoodEntry, useClarifyFoodEntry, useDeleteFoodEntry, useRetryFoodEntry } from "../lib/nutrition";
import { Badge, Button, inputClass } from "./ui";

const MEAL_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
  during_activity: "Fueling",
};

export function FoodEntryRow({ entry }: { entry: FoodEntryDto }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const clarify = useClarifyFoodEntry();
  const retry = useRetryFoodEntry();
  const accept = useAcceptFoodEntry();
  const del = useDeleteFoodEntry();

  const isEstimating = entry.status === "estimating";
  const needsInfo = entry.status === "needs_info";
  const isError = entry.status === "error";
  const questions = entry.estimationMeta?.followUpQuestions ?? [];

  const handleSubmitClarification = async () => {
    const payload: FoodClarificationTurn[] = questions
      .map((q) => ({ question: q.question, answer: (answers[q.id] ?? "").trim() }))
      .filter((t) => t.answer.length > 0);
    if (payload.length === 0) return;
    await clarify.mutateAsync({ id: entry.id, answers: payload });
    setAnswers({});
  };

  const containerClass =
    needsInfo || isError
      ? "my-1.5 space-y-2.5 rounded-xl border border-ember/50 bg-ember/[0.05] p-3"
      : "py-2.5";

  return (
    <li className={containerClass}>
      <div className="flex items-start gap-3">
        {entry.photoKey && (
          <img
            src={`/api/food/photo/${entry.photoKey.replace(/^food\//, "")}`}
            alt=""
            className="h-14 w-14 shrink-0 rounded-lg object-cover"
          />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {entry.meal && <Badge>{MEAL_LABELS[entry.meal]}</Badge>}
            {isEstimating ? (
              <span className="inline-flex animate-pulse items-center rounded-full bg-pine/10 px-2 py-0.5 text-[11px] font-medium text-pine dark:bg-emerald-300/15 dark:text-emerald-200">
                Estimating…
              </span>
            ) : isError ? (
              <span className="inline-flex items-center rounded-full bg-ember/15 px-2 py-0.5 text-[11px] font-semibold text-ember">
                Estimate failed
              </span>
            ) : needsInfo ? (
              <>
                <span className="inline-flex items-center rounded-full bg-ember/15 px-2 py-0.5 text-[11px] font-semibold text-ember">
                  Needs more info
                </span>
                <span className="text-xs font-semibold text-ember">
                  ~{Math.round(entry.kcal)} kcal
                </span>
                {entry.kcalMin != null && entry.kcalMax != null && (
                  <span className="text-[11px] text-ember/80">
                    ({Math.round(entry.kcalMin)}–{Math.round(entry.kcalMax)})
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="text-sm font-semibold">{Math.round(entry.kcal)} kcal</span>
                {entry.kcalMin != null && entry.kcalMax != null && (
                  <span className="text-[11px] text-rock">
                    ({Math.round(entry.kcalMin)}–{Math.round(entry.kcalMax)})
                  </span>
                )}
              </>
            )}
          </div>

          <p className="text-xs text-neutral-800 dark:text-neutral-200">{entry.description}</p>

          {!isEstimating && !isError && (
            <p className="text-[11px] text-rock">
              P {entry.proteinG}g · C {entry.carbsG}g · F {entry.fatG}g
            </p>
          )}
        </div>

        <Button
          variant="ghost"
          className="min-h-8 px-2 text-xs text-rock hover:text-ember"
          disabled={del.isPending}
          onClick={() => del.mutate(entry.id)}
          aria-label="Delete meal"
        >
          ✕
        </Button>
      </div>

      {/* Red Needs-More-Info follow-up questions */}
      {needsInfo && questions.length > 0 && (
        <div className="space-y-2 border-t border-ember/20 pt-2.5">
          {questions.map((q) => (
            <div key={q.id} className="space-y-1.5">
              <p className="text-xs font-medium text-ember">{q.question}</p>
              {q.suggestions.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {q.suggestions.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: s }))}
                      className={`rounded-full px-2.5 py-1 text-xs transition ${
                        answers[q.id] === s
                          ? "bg-ember text-white"
                          : "bg-white text-neutral-800 hover:bg-black/5 dark:bg-neutral-900 dark:text-neutral-200"
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              )}
              <input
                type="text"
                className={`${inputClass} min-h-9 text-xs`}
                placeholder="Or type your answer…"
                value={answers[q.id] ?? ""}
                onChange={(e) => setAnswers((prev) => ({ ...prev, [q.id]: e.target.value }))}
              />
            </div>
          ))}
          <div className="flex flex-wrap gap-2 pt-1">
            <Button
              className="min-h-9 px-3 text-xs"
              disabled={clarify.isPending || Object.values(answers).every((v) => !v.trim())}
              onClick={handleSubmitClarification}
            >
              {clarify.isPending ? "Updating…" : "Update estimate"}
            </Button>
            <Button
              variant="ghost"
              className="min-h-9 px-3 text-xs"
              disabled={accept.isPending}
              onClick={() => accept.mutate(entry.id)}
            >
              Keep rough estimate
            </Button>
          </div>
        </div>
      )}

      {/* Red Error + Retry */}
      {isError && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ember/20 pt-2 text-xs">
          <span className="text-ember">{entry.estimationMeta?.error || "Could not estimate calories."}</span>
          <Button
            variant="danger"
            className="min-h-8 px-3 text-xs"
            disabled={retry.isPending}
            onClick={() => retry.mutate(entry.id)}
          >
            {retry.isPending ? "Retrying…" : "Retry"}
          </Button>
        </div>
      )}
    </li>
  );
}
