import {
  MEAL_TYPES,
  type FoodClarificationTurn,
  type FoodEstimateResponseDto,
  type FoodPresetDto,
  type MealType,
} from "@trailblazer/shared";
import { useEffect, useRef, useState } from "react";
import { FoodEntryRow } from "../components/FoodEntryRow";
import { FoodPresetsPicker } from "../components/FoodPresetsPicker";
import { Badge, Button, Card, inputClass, NumberInput } from "../components/ui";
import { maybeNotifyCalorieLimit } from "../lib/notifications";
import {
  localIsoDate,
  shiftIsoDate,
  useEstimateFood,
  useFoodPresets,
  useLogFoodAsync,
  useNutritionDay,
  useSaveFoodEntry,
  useSpeechDictation,
} from "../lib/nutrition";

const MEAL_LABELS: Record<MealType, string> = {
  breakfast: "Breakfast",
  lunch: "Lunch",
  dinner: "Dinner",
  snack: "Snack",
  during_activity: "Fueling",
};

function defaultMealForHour(): MealType {
  const h = new Date().getHours();
  if (h < 11) return "breakfast";
  if (h < 15) return "lunch";
  if (h < 21) return "dinner";
  return "snack";
}

const PORTION_SCALES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

export function FoodPage() {
  const today = localIsoDate();
  const [date, setDate] = useState(today);

  // Composer state
  const [logMode, setLogMode] = useState<"ai" | "manual">("ai");
  const [meal, setMeal] = useState<MealType>(defaultMealForHour);
  const [description, setDescription] = useState("");
  const [manualKcal, setManualKcal] = useState<number | null>(null);
  const [manualProtein, setManualProtein] = useState<number | null>(null);
  const [manualCarbs, setManualCarbs] = useState<number | null>(null);
  const [manualFat, setManualFat] = useState<number | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [draftEstimate, setDraftEstimate] = useState<FoodEstimateResponseDto | null>(null);
  const [selectedPreset, setSelectedPreset] = useState<FoodPresetDto | null>(null);
  const [portionScale, setPortionScale] = useState<number>(1);
  const [presetSearch, setPresetSearch] = useState("");
  const [clarifications, setClarifications] = useState<FoodClarificationTurn[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editedKcal, setEditedKcal] = useState<number | null>(null);
  const [editedProtein, setEditedProtein] = useState<number | null>(null);
  const [editedCarbs, setEditedCarbs] = useState<number | null>(null);
  const [editedFat, setEditedFat] = useState<number | null>(null);
  const [userCorrected, setUserCorrected] = useState(false);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const dayQuery = useNutritionDay(date);
  const presetsQuery = useFoodPresets(meal, presetSearch);
  const estimateMut = useEstimateFood();
  const logAsync = useLogFoodAsync();
  const saveEntry = useSaveFoodEntry();

  const dictation = useSpeechDictation((transcript) => {
    setDescription((prev) => (prev.trim() ? `${prev.trim()} ${transcript}` : transcript));
  });

  const day = dayQuery.data;

  // Trigger native/web calorie alert once per day if viewing today and threshold crossed
  useEffect(() => {
    if (!day || date !== today) return;
    maybeNotifyCalorieLimit({
      date: day.date,
      remainingKcal: day.remainingKcal,
      alertTriggered: day.alertTriggered,
      enabled: day.settings.calorieAlertEnabled,
    });
  }, [day, date, today]);

  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  const applyEstimateResult = (res: FoodEstimateResponseDto) => {
    setDraftEstimate(res);
    setEditedKcal(res.estimate.totalKcal);
    setEditedProtein(res.estimate.proteinG);
    setEditedCarbs(res.estimate.carbsG);
    setEditedFat(res.estimate.fatG);
    setUserCorrected(false);
    setAnswers({});
  };

  const handlePhotoChange = (file: File | null) => {
    if (photoPreview) URL.revokeObjectURL(photoPreview);
    setPhotoFile(file);
    setPhotoPreview(file ? URL.createObjectURL(file) : null);
  };

  const handleLogAsync = async () => {
    if (!description.trim() && !photoFile) return;
    const eatenAt = date === today ? new Date().toISOString() : `${date}T12:00:00.000Z`;
    await logAsync.mutateAsync({
      description,
      meal,
      photo: photoFile,
      eatenAt,
    });
    setDescription("");
    handlePhotoChange(null);
    setSelectedPreset(null);
    setDraftEstimate(null);
  };

  const handleLogManual = async () => {
    if (!description.trim() || manualKcal == null || manualKcal < 0) return;
    const eatenAt = date === today ? new Date().toISOString() : `${date}T12:00:00.000Z`;
    await saveEntry.mutateAsync({
      eatenAt,
      meal,
      description: description.trim(),
      items: [],
      kcal: Math.round(manualKcal),
      proteinG: manualProtein ?? 0,
      carbsG: manualCarbs ?? 0,
      fatG: manualFat ?? 0,
      confidence: "high",
      userCorrected: true,
    });
    setDescription("");
    setManualKcal(null);
    setManualProtein(null);
    setManualCarbs(null);
    setManualFat(null);
  };

  const handleQuickLogPreset = async (preset: FoodPresetDto) => {
    const eatenAt = date === today ? new Date().toISOString() : `${date}T12:00:00.000Z`;
    await saveEntry.mutateAsync({
      eatenAt,
      meal,
      description: preset.description,
      photoKey: preset.photoKey,
      items: preset.items,
      kcal: preset.kcal,
      kcalMin: preset.kcalMin,
      kcalMax: preset.kcalMax,
      proteinG: preset.proteinG,
      carbsG: preset.carbsG,
      fatG: preset.fatG,
      confidence: "high",
      userCorrected: false,
    });
  };

  const applyPresetWithScale = (preset: FoodPresetDto, scale: number) => {
    const round1 = (n: number) => Math.round(n * scale * 10) / 10;
    const totalKcal = Math.round(preset.kcal * scale);
    const kcalMin = preset.kcalMin != null ? Math.round(preset.kcalMin * scale) : totalKcal;
    const kcalMax = preset.kcalMax != null ? Math.round(preset.kcalMax * scale) : totalKcal;
    const scaledItems = preset.items.map((item) => ({
      ...item,
      grams: Math.round(item.grams * scale),
      kcal: Math.round(item.kcal * scale),
      kcalMin: item.kcalMin != null ? Math.round(item.kcalMin * scale) : undefined,
      kcalMax: item.kcalMax != null ? Math.round(item.kcalMax * scale) : undefined,
      proteinG: round1(item.proteinG),
      carbsG: round1(item.carbsG),
      fatG: round1(item.fatG),
    }));
    const synthetic: FoodEstimateResponseDto = {
      photoKey: preset.photoKey,
      provider: "gemini",
      model: "preset",
      estimate: {
        items: scaledItems,
        totalKcal,
        kcalMin,
        kcalMax,
        kcalDelta: Math.max(0, kcalMax - kcalMin),
        proteinG: round1(preset.proteinG),
        carbsG: round1(preset.carbsG),
        fatG: round1(preset.fatG),
        confidence: "high",
        needsClarification: false,
        followUpQuestions: [],
        notes:
          scale === 1
            ? "Loaded from your past meal history."
            : `Scaled to ${scale}× your usual portion.`,
      },
    };
    setSelectedPreset(preset);
    setPortionScale(scale);
    applyEstimateResult(synthetic);
    setUserCorrected(scale !== 1);
  };

  const handleSelectPresetToEdit = (preset: FoodPresetDto) => {
    setLogMode("ai");
    setDescription(preset.description);
    handlePhotoChange(null);
    setClarifications([]);
    applyPresetWithScale(preset, 1);
  };

  const handleRefine = async () => {
    if (!draftEstimate) return;
    const newTurns: FoodClarificationTurn[] = draftEstimate.estimate.followUpQuestions
      .map((q) => ({ question: q.question, answer: (answers[q.id] ?? "").trim() }))
      .filter((t) => t.answer.length > 0);
    if (newTurns.length === 0) return;

    const merged = [...clarifications, ...newTurns];
    setClarifications(merged);
    const res = await estimateMut.mutateAsync({
      description,
      meal,
      photoKey: draftEstimate.photoKey,
      clarifications: merged,
    });
    applyEstimateResult(res);
  };

  const resetComposer = () => {
    setDescription("");
    handlePhotoChange(null);
    setDraftEstimate(null);
    setSelectedPreset(null);
    setPortionScale(1);
    setClarifications([]);
    setAnswers({});
    setEditedKcal(null);
    setEditedProtein(null);
    setEditedCarbs(null);
    setEditedFat(null);
    setUserCorrected(false);
    estimateMut.reset();
  };

  const handleSaveMeal = async () => {
    if (!draftEstimate) return;
    const est = draftEstimate.estimate;
    const eatenAt = date === today ? new Date().toISOString() : `${date}T12:00:00.000Z`;
    await saveEntry.mutateAsync({
      eatenAt,
      meal,
      description: description.trim() || est.items.map((i) => i.name).join(", ") || "Logged meal",
      photoKey: draftEstimate.photoKey,
      items: est.items,
      kcal: editedKcal ?? est.totalKcal,
      kcalMin: est.kcalMin,
      kcalMax: est.kcalMax,
      proteinG: editedProtein ?? est.proteinG,
      carbsG: editedCarbs ?? est.carbsG,
      fatG: editedFat ?? est.fatG,
      confidence: est.confidence,
      userCorrected,
    });
    resetComposer();
  };

  return (
    <section className="space-y-4 pt-2 pb-6">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Food</h1>
        <div className="flex items-center gap-1">
          <Button variant="ghost" className="min-h-9 px-2.5 text-xs" onClick={() => setDate((d) => shiftIsoDate(d, -1))}>
            ←
          </Button>
          <span className="min-w-24 text-center text-xs font-medium text-rock">
            {date === today ? "Today" : date}
          </span>
          <Button
            variant="ghost"
            className="min-h-9 px-2.5 text-xs"
            disabled={date >= today}
            onClick={() => setDate((d) => shiftIsoDate(d, 1))}
          >
            →
          </Button>
        </div>
      </div>

      {/* Meal Composer */}
      <Card className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">Log a meal</h2>
              <div className="flex items-center gap-2">
                <div className="inline-flex rounded-full bg-black/5 p-0.5 dark:bg-white/10" role="tablist" aria-label="Logging mode">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={logMode === "ai"}
                    onClick={() => setLogMode("ai")}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      logMode === "ai"
                        ? "bg-pine text-white shadow-sm dark:bg-emerald-300 dark:text-neutral-950"
                        : "text-rock hover:text-neutral-900 dark:hover:text-white"
                    }`}
                  >
                    Log with AI
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={logMode === "manual"}
                    onClick={() => setLogMode("manual")}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                      logMode === "manual"
                        ? "bg-pine text-white shadow-sm dark:bg-emerald-300 dark:text-neutral-950"
                        : "text-rock hover:text-neutral-900 dark:hover:text-white"
                    }`}
                  >
                    Log manually
                  </button>
                </div>
                {logMode === "ai" && draftEstimate && (
                  <Button variant="ghost" className="min-h-8 px-2 text-xs" onClick={resetComposer}>
                    Clear
                  </Button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {MEAL_TYPES.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMeal(m)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    meal === m
                      ? "bg-pine text-white dark:bg-emerald-300 dark:text-neutral-950"
                      : "bg-black/5 text-rock hover:bg-black/10 dark:bg-white/10"
                  }`}
                >
                  {MEAL_LABELS[m]}
                </button>
              ))}
            </div>

            <FoodPresetsPicker
              presets={presetsQuery.data?.presets ?? []}
              isLoading={presetsQuery.isPending}
              isSaving={saveEntry.isPending}
              activeMeal={meal}
              search={presetSearch}
              onSearchChange={setPresetSearch}
              onQuickLog={handleQuickLogPreset}
              onSelectToEdit={handleSelectPresetToEdit}
            />

            {logMode === "manual" ? (
              <div className="space-y-3">
                <input
                  type="text"
                  className={`${inputClass} py-2.5 text-sm`}
                  placeholder='What did you eat? e.g. "Quest chocolate protein bar"'
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Calories</span>
                    <NumberInput value={manualKcal} onChange={setManualKcal} suffix="kcal" integer allowEmpty />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Protein (opt)</span>
                    <NumberInput value={manualProtein} onChange={setManualProtein} suffix="g" allowEmpty />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Carbs (opt)</span>
                    <NumberInput value={manualCarbs} onChange={setManualCarbs} suffix="g" allowEmpty />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Fat (opt)</span>
                    <NumberInput value={manualFat} onChange={setManualFat} suffix="g" allowEmpty />
                  </div>
                </div>
                {saveEntry.isError && <p className="text-xs text-ember">{saveEntry.error.message}</p>}
                <div className="flex justify-end">
                  <Button
                    className="min-h-10 px-4 text-xs"
                    disabled={saveEntry.isPending || !description.trim() || manualKcal == null || manualKcal < 0}
                    onClick={handleLogManual}
                  >
                    {saveEntry.isPending ? "Saving…" : "Save meal"}
                  </Button>
                </div>
              </div>
            ) : (
              <>
            <textarea
              rows={3}
              className={`${inputClass} py-2.5 text-sm`}
              placeholder='Describe or dictate what you ate, e.g. "100g oatmeal with soy milk, yogurt, a bit of honey and protein powder"'
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />

            {dictation.interimText && (
              <p className="rounded-lg bg-pine/10 px-2.5 py-1.5 text-xs italic text-pine dark:bg-emerald-400/10 dark:text-emerald-200">
                Listening: "{dictation.interimText}"
              </p>
            )}

            {photoPreview && (
              <div className="relative inline-block">
                <img src={photoPreview} alt="Meal preview" className="h-28 w-28 rounded-xl object-cover" />
                <button
                  type="button"
                  onClick={() => handlePhotoChange(null)}
                  className="absolute -top-2 -right-2 flex h-6 w-6 items-center justify-center rounded-full bg-neutral-900 text-xs text-white"
                  aria-label="Remove photo"
                >
                  ×
                </button>
              </div>
            )}

            {dictation.error && <p className="text-xs text-ember">{dictation.error}</p>}

            <div className="flex flex-wrap items-center gap-2">
              {dictation.supported && (
                <Button
                  variant={dictation.listening ? "danger" : "secondary"}
                  className="min-h-10 px-3 text-xs"
                  disabled={dictation.transcribing}
                  onClick={dictation.toggle}
                >
                  {dictation.transcribing
                    ? "Transcribing…"
                    : dictation.listening
                      ? "⏹ Stop"
                      : "🎙️ Dictate"}
                </Button>
              )}
              <Button
                variant="secondary"
                className="min-h-10 px-3 text-xs"
                onClick={() => cameraInputRef.current?.click()}
              >
                📷 Camera
              </Button>
              <Button
                variant="secondary"
                className="min-h-10 px-3 text-xs"
                onClick={() => galleryInputRef.current?.click()}
              >
                🖼️ Gallery
              </Button>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  if (f) handlePhotoChange(f);
                  e.target.value = "";
                }}
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  if (f) handlePhotoChange(f);
                  e.target.value = "";
                }}
              />
              <Button
                className="ml-auto min-h-10 px-4 text-xs"
                disabled={logAsync.isPending || (!description.trim() && !photoFile)}
                onClick={handleLogAsync}
              >
                {logAsync.isPending ? "Adding…" : "Log meal"}
              </Button>
            </div>

            {logAsync.isError && <p className="text-xs text-ember">{logAsync.error.message}</p>}
            {estimateMut.isError && <p className="text-xs text-ember">{estimateMut.error.message}</p>}

            {/* Estimate result + optional clarification loop */}
            {draftEstimate && (
              <div className="space-y-3 rounded-xl border border-black/10 bg-black/[0.02] p-3 dark:border-white/10 dark:bg-white/[0.03]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-base font-semibold">
                      ~{editedKcal ?? draftEstimate.estimate.totalKcal} kcal
                    </div>
                    <div className="text-xs text-rock">
                      Range: {draftEstimate.estimate.kcalMin}–{draftEstimate.estimate.kcalMax} kcal (±
                      {Math.round(draftEstimate.estimate.kcalDelta / 2)} kcal)
                    </div>
                  </div>
                  <Badge
                    tone={
                      draftEstimate.estimate.confidence === "high"
                        ? "accent"
                        : draftEstimate.estimate.confidence === "low"
                          ? "warn"
                          : "neutral"
                    }
                  >
                    {draftEstimate.estimate.confidence} confidence
                  </Badge>
                </div>

                {draftEstimate.estimate.items.length > 0 && (
                  <ul className="divide-y divide-black/5 text-xs dark:divide-white/5">
                    {draftEstimate.estimate.items.map((item, i) => (
                      <li key={`${item.name}-${i}`} className="flex items-center justify-between py-1">
                        <span>
                          {item.name} <span className="text-rock">({item.grams}g)</span>
                        </span>
                        <span className="font-medium">
                          {item.kcal} kcal · P {item.proteinG}g · C {item.carbsG}g · F {item.fatG}g
                        </span>
                      </li>
                    ))}
                  </ul>
                )}

                {draftEstimate.estimate.notes && (
                  <p className="text-xs text-rock">{draftEstimate.estimate.notes}</p>
                )}

                {/* Follow-up questions when range > threshold (default 200 kcal) */}
                {draftEstimate.estimate.needsClarification && draftEstimate.estimate.followUpQuestions.length > 0 && (
                  <div className="space-y-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3">
                    <div className="text-xs font-semibold text-amber-800 dark:text-amber-300">
                      Range is wide ({draftEstimate.estimate.kcalDelta} kcal spread) — quick follow-up to narrow it down:
                    </div>
                    {draftEstimate.estimate.followUpQuestions.map((q) => (
                      <div key={q.id} className="space-y-1.5">
                        <p className="text-xs font-medium">{q.question}</p>
                        {q.suggestions.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {q.suggestions.map((s) => (
                              <button
                                key={s}
                                type="button"
                                onClick={() => setAnswers((prev) => ({ ...prev, [q.id]: s }))}
                                className={`rounded-full px-2.5 py-1 text-xs transition ${
                                  answers[q.id] === s
                                    ? "bg-pine text-white dark:bg-emerald-300 dark:text-neutral-950"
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
                        disabled={
                          estimateMut.isPending ||
                          Object.values(answers).every((v) => !v.trim())
                        }
                        onClick={handleRefine}
                      >
                        {estimateMut.isPending ? "Refining…" : "Refine estimate"}
                      </Button>
                    </div>
                  </div>
                )}

                {/* Quick portion scale when loaded from a past meal preset */}
                {selectedPreset && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-rock">Portion:</span>
                    {PORTION_SCALES.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => applyPresetWithScale(selectedPreset, s)}
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium transition ${
                          portionScale === s
                            ? "bg-pine text-white dark:bg-emerald-300 dark:text-neutral-950"
                            : "bg-black/5 text-rock hover:bg-black/10 dark:bg-white/10"
                        }`}
                      >
                        {s}×
                      </button>
                    ))}
                  </div>
                )}

                {/* Quick manual tweak before saving */}
                <div className="grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Calories</span>
                    <NumberInput
                      value={editedKcal}
                      onChange={(v) => {
                        setEditedKcal(v);
                        setUserCorrected(true);
                      }}
                      suffix="kcal"
                      integer
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Protein</span>
                    <NumberInput
                      value={editedProtein}
                      onChange={(v) => {
                        setEditedProtein(v);
                        setUserCorrected(true);
                      }}
                      suffix="g"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Carbs</span>
                    <NumberInput
                      value={editedCarbs}
                      onChange={(v) => {
                        setEditedCarbs(v);
                        setUserCorrected(true);
                      }}
                      suffix="g"
                    />
                  </div>
                  <div className="space-y-1">
                    <span className="text-[11px] text-rock">Fat</span>
                    <NumberInput
                      value={editedFat}
                      onChange={(v) => {
                        setEditedFat(v);
                        setUserCorrected(true);
                      }}
                      suffix="g"
                    />
                  </div>
                </div>

                {saveEntry.isError && <p className="text-xs text-ember">{saveEntry.error.message}</p>}

                <div className="flex justify-end gap-2">
                  <Button
                    variant={draftEstimate.estimate.needsClarification ? "secondary" : "primary"}
                    disabled={saveEntry.isPending}
                    onClick={handleSaveMeal}
                  >
                    {saveEntry.isPending
                      ? "Saving…"
                      : draftEstimate.estimate.needsClarification
                        ? "Log rough estimate anyway"
                        : "Save meal"}
                  </Button>
                </div>
              </div>
            )}
              </>
            )}
          </Card>

      {/* Logged Meals */}
      {dayQuery.isPending && <Card className="text-sm text-rock">Loading logged meals…</Card>}
      {dayQuery.isError && <Card className="text-sm text-ember">Could not load meals: {dayQuery.error.message}</Card>}

      {day && (
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">
              {date === today ? "Today's meals" : `Meals on ${date}`} ({day.entries.length})
            </h2>
            <span className="text-xs font-semibold text-pine dark:text-emerald-200">
              {Math.round(day.totals.kcal)} kcal
            </span>
          </div>

          {day.entries.length === 0 ? (
            <p className="text-xs text-rock">No meals logged yet for this day.</p>
          ) : (
            <ul className="divide-y divide-black/10 dark:divide-white/10">
              {day.entries.map((entry) => (
                <FoodEntryRow key={entry.id} entry={entry} />
              ))}
            </ul>
          )}
        </Card>
      )}
    </section>
  );
}
