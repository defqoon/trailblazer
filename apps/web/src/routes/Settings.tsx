import { useState } from "react";
import { Connections } from "../components/Connections";
import { NutritionSettingsPanel } from "../components/NutritionSettingsPanel";
import { WeightProgressCard } from "../components/WeightProgressCard";
import { Badge, Card } from "../components/ui";
import { localIsoDate, useNutritionDay } from "../lib/nutrition";

export function SettingsPage() {
  const dayQuery = useNutritionDay(localIsoDate());
  const day = dayQuery.data;
  const [savedToast, setSavedToast] = useState(false);

  return (
    <section className="space-y-4 pt-2 pb-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Settings</h1>
        {savedToast && <Badge tone="accent">Saved</Badge>}
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold">Connections</h2>
        <Connections returnPath="/settings" />
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold">Nutrition targets & notifications</h2>
        {dayQuery.isPending && <Card className="text-sm text-rock">Loading settings…</Card>}
        {dayQuery.isError && <Card className="text-sm text-ember">{dayQuery.error.message}</Card>}
        {day && (
          <NutritionSettingsPanel
            settings={day.settings}
            bmrLabel={day.targets.bmr.label}
            bmrKcal={day.targets.bmr.bmrKcal}
            onSaved={() => {
              setSavedToast(true);
              setTimeout(() => setSavedToast(false), 2500);
            }}
          />
        )}
      </div>

      {day && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold">Weight & Renpho data</h2>
          <WeightProgressCard trend={day.weightTrend} />
        </div>
      )}
    </section>
  );
}
