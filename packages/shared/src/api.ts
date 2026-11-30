import type {
  AthleteProfile,
  FoodEntryStatus,
  FoodEstimate,
  FoodEstimationMeta,
  FoodItem,
  Goal,
  MealType,
  NutritionSettings,
  Phase,
  WorkoutStep,
  WorkoutType,
} from "./schemas";
import type { DailyTargets, DayTotals, NutritionRecommendation, WeightTrendSummary } from "./nutrition";
import type { PlanSummary } from "./plan/periodization";
import type { Sport } from "./sports";

export type WorkoutStatus = "planned" | "done" | "partial" | "skipped";

export interface WorkoutDto {
  id: number;
  date: string;
  sport: Sport;
  type: WorkoutType;
  title: string;
  durationMin: number;
  distanceKm: number | null;
  verticalM: number | null;
  intensity: string | null;
  description: string;
  steps: WorkoutStep[];
  key: boolean;
  status: WorkoutStatus;
}

export interface WeekDto {
  id: number;
  index: number;
  weekStart: string;
  phase: Phase;
  isRecovery: boolean;
  targetHours: number;
  targetVerticalM: number;
  targetLongMin: number;
  sports: Sport[];
  notes: string[];
  workouts: WorkoutDto[];
}

export interface CurrentPlanDto {
  plan: { id: number; startDate: string; createdAt: string; summary: PlanSummary } | null;
  goal: (Goal & { id: number }) | null;
  weeks: WeekDto[];
  /** Last saved profile, used to prefill the wizard. */
  profile: AthleteProfile | null;
}

export interface FoodEntryDto {
  id: number;
  eatenAt: string;
  meal: MealType | null;
  description: string;
  photoKey: string | null;
  items: FoodItem[];
  kcal: number;
  kcalMin: number | null;
  kcalMax: number | null;
  proteinG: number;
  carbsG: number;
  fatG: number;
  confidence: "low" | "medium" | "high" | null;
  status: FoodEntryStatus;
  estimationMeta: FoodEstimationMeta | null;
  userCorrected: boolean;
  createdAt: string;
}

export interface FoodEstimateResponseDto {
  photoKey: string | null;
  provider: "gemini";
  model: string;
  estimate: FoodEstimate;
}

export interface FoodPresetDto {
  /** Stable key derived from normalized meal description. */
  key: string;
  description: string;
  meal: MealType | null;
  photoKey: string | null;
  items: FoodItem[];
  kcal: number;
  kcalMin: number | null;
  kcalMax: number | null;
  proteinG: number;
  carbsG: number;
  fatG: number;
  /** Number of times this meal was logged in the lookback window. */
  count: number;
  lastEatenAt: string;
}

export interface FoodPresetsResponseDto {
  presets: FoodPresetDto[];
}

export interface FoodTranscribeResponseDto {
  transcript: string;
  provider: "gemini";
  model: string;
}

export interface NutritionDayWorkoutDto {
  id: number;
  source: string;
  name: string;
  sport: string;
  movingTimeS: number;
  distanceM: number;
  kcal: number;
  estimated: boolean;
}

export interface NutritionDayDto {
  date: string;
  settings: NutritionSettings;
  targets: DailyTargets;
  totals: DayTotals;
  remainingKcal: number;
  alertTriggered: boolean;
  steps: number | null;
  stepsUpdatedAt: string | null;
  restingHr: number | null;
  workouts: NutritionDayWorkoutDto[];
  plannedToday: Array<{ id: number; title: string; sport: string; durationMin: number; status: WorkoutStatus }>;
  entries: FoodEntryDto[];
  recommendations: NutritionRecommendation[];
  weightTrend: WeightTrendSummary;
}

export interface DexaScanDto {
  id: number;
  scanDate: string;
  status: "processing" | "review" | "confirmed" | "failed";
  r2Key: string;
  sourceUrl: string | null;
  weightKg: number | null;
  totalFatPct: number | null;
  fatMassKg: number | null;
  leanMassKg: number | null;
  boneMassKg: number | null;
  visceralFatG: number | null;
  boneDensityTScore: number | null;
  bmrKcal: number | null;
  createdAt: string;
}

export interface LatestScaleDto {
  measuredAt: string;
  weightKg: number;
  fatPct: number | null;
  muscleKg: number | null;
  bmrKcal: number | null;
  source: string;
}

export interface ProfileDto {
  profile: AthleteProfile | null;
  completed: boolean;
  latestScaleWeightKg: number | null;
  latestScaleFatPct: number | null;
  latestScale: LatestScaleDto | null;
  dexaScans: DexaScanDto[];
}

export interface AiUsageDto {
  model: string;
  ptDate: string;
  today: {
    requests: number;
    okRequests: number;
    rateLimited: number;
    errors: number;
    totalTokens: number;
  };
  last7Days: {
    requests: number;
    totalTokens: number;
  };
}
