import type { FoodPresetDto, MealType } from "@trailblazer/shared";
import { useState } from "react";
import { Badge, Button, inputClass } from "./ui";

const MEAL_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
  during_activity: "Fueling",
};

interface FoodPresetsPickerProps {
  presets: FoodPresetDto[];
  isLoading: boolean;
  isSaving: boolean;
  activeMeal: MealType;
  search: string;
  onSearchChange: (q: string) => void;
  onQuickLog: (preset: FoodPresetDto) => Promise<void>;
  onSelectToEdit: (preset: FoodPresetDto) => void;
}

export function FoodPresetsPicker({
  presets,
  isLoading,
  isSaving,
  activeMeal,
  search,
  onSearchChange,
  onQuickLog,
  onSelectToEdit,
}: FoodPresetsPickerProps) {
  const [expanded, setExpanded] = useState(false);
  const [loggingKey, setLoggingKey] = useState<string | null>(null);

  const visible = expanded ? presets : presets.slice(0, 4);

  const handleQuickLog = async (preset: FoodPresetDto) => {
    setLoggingKey(preset.key);
    try {
      await onQuickLog(preset);
    } finally {
      setLoggingKey(null);
    }
  };

  if (!isLoading && presets.length === 0 && !search.trim()) {
    return null;
  }

  return (
    <div className="space-y-2.5 rounded-xl border border-black/10 bg-black/[0.02] p-3 dark:border-white/10 dark:bg-white/[0.03]">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-rock">
            Repeat a past meal
          </h3>
          <p className="text-[11px] text-rock">
            Tap + Log for instant entry, or Tweak to adjust portion.
          </p>
        </div>
        {presets.length > 4 && (
          <Button
            variant="ghost"
            className="min-h-8 px-2 text-xs"
            onClick={() => setExpanded((e) => !e)}
          >
            {expanded ? "Show less" : `All (${presets.length})`}
          </Button>
        )}
      </div>

      {(presets.length > 4 || search.trim().length > 0) && (
        <input
          type="search"
          className={`${inputClass} min-h-9 text-xs`}
          placeholder="Search past meals (e.g. oatmeal, smoothie, chicken)…"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
        />
      )}

      {isLoading ? (
        <p className="text-xs text-rock">Loading past meals…</p>
      ) : visible.length === 0 ? (
        <p className="text-xs text-rock">No past meals match "{search}".</p>
      ) : (
        <ul className="divide-y divide-black/10 dark:divide-white/10">
          {visible.map((preset) => {
            const busy = isSaving && loggingKey === preset.key;
            return (
              <li key={preset.key} className="flex items-center gap-2.5 py-2 first:pt-0 last:pb-0">
                {preset.photoKey && (
                  <img
                    src={`/api/food/photo/${preset.photoKey.replace(/^food\//, "")}`}
                    alt=""
                    className="h-10 w-10 shrink-0 rounded-lg object-cover"
                  />
                )}
                <button
                  type="button"
                  onClick={() => onSelectToEdit(preset)}
                  className="min-w-0 flex-1 text-left transition hover:opacity-80"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-neutral-900 dark:text-neutral-100">
                      {preset.description}
                    </span>
                    {preset.count > 1 && <Badge tone="accent">×{preset.count}</Badge>}
                    {preset.meal && preset.meal !== activeMeal && (
                      <Badge>{MEAL_LABELS[preset.meal]}</Badge>
                    )}
                  </div>
                  <p className="text-[11px] text-rock">
                    <strong className="text-neutral-800 dark:text-neutral-200">
                      {Math.round(preset.kcal)} kcal
                    </strong>{" "}
                    · P {preset.proteinG}g · C {preset.carbsG}g · F {preset.fatG}g
                  </p>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    variant="ghost"
                    className="min-h-8 px-2 text-xs text-rock"
                    onClick={() => onSelectToEdit(preset)}
                  >
                    Tweak
                  </Button>
                  <Button
                    variant="secondary"
                    className="min-h-8 px-2.5 text-xs"
                    disabled={isSaving}
                    onClick={() => handleQuickLog(preset)}
                  >
                    {busy ? "…" : "+ Log"}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
