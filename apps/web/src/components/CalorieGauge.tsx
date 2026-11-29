interface CalorieGaugeProps {
  consumedKcal: number;
  targetKcal: number;
  alertTriggered?: boolean;
}

export function CalorieGauge({ consumedKcal, targetKcal, alertTriggered = false }: CalorieGaugeProps) {
  const consumed = Math.max(0, Math.round(consumedKcal));
  const target = Math.max(0, Math.round(targetKcal));
  const remaining = target - consumed;
  const ratio = target > 0 ? Math.min(1, consumed / target) : 0;
  const pct = target > 0 ? Math.round((consumed / target) * 100) : 0;

  const r = 92;
  const cx = 120;
  const cy = 112;
  const arcLength = Math.PI * r;
  const dashOffset = arcLength * (1 - ratio);
  const arcPath = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;

  const isOver = target > 0 && consumed > target;
  const strokeClass = isOver
    ? "stroke-ember"
    : alertTriggered
      ? "stroke-amber-500"
      : "stroke-pine dark:stroke-emerald-400";

  const statusTextClass = isOver
    ? "text-ember"
    : alertTriggered
      ? "text-amber-600 dark:text-amber-400"
      : "text-moss dark:text-emerald-300";

  return (
    <div className="flex flex-col items-center">
      <div className="relative w-full max-w-[260px]">
        <svg
          viewBox="0 0 240 132"
          className="h-auto w-full overflow-visible"
          role="img"
          aria-label={`Calories consumed: ${consumed} of ${target} kcal (${pct}%)`}
        >
          {/* Background track */}
          <path
            d={arcPath}
            fill="none"
            strokeWidth={16}
            strokeLinecap="round"
            className="stroke-black/10 dark:stroke-white/10"
          />
          {/* Progress fill */}
          {ratio > 0 && (
            <path
              d={arcPath}
              fill="none"
              strokeWidth={16}
              strokeLinecap="round"
              strokeDasharray={arcLength}
              strokeDashoffset={dashOffset}
              className={`${strokeClass} transition-all duration-500 ease-out`}
            />
          )}
          {/* Scale endpoint labels */}
          <text x={cx - r} y={cy + 18} textAnchor="middle" className="fill-rock text-[10px]">
            0
          </text>
          <text x={cx + r} y={cy + 18} textAnchor="middle" className="fill-rock text-[10px]">
            {target}
          </text>
        </svg>

        {/* Center readout inside the gauge arch */}
        <div className="pointer-events-none absolute inset-x-0 bottom-5 flex flex-col items-center text-center">
          <div className="flex items-baseline gap-1">
            <span className="text-3xl font-bold tracking-tight text-pine dark:text-emerald-200">
              {consumed}
            </span>
            <span className="text-xs font-medium text-rock">kcal</span>
          </div>
          <span className="text-xs text-rock">of {target} kcal target</span>
          <span className={`mt-0.5 text-xs font-semibold ${statusTextClass}`}>
            {remaining >= 0 ? `${remaining} kcal left` : `${Math.abs(remaining)} kcal over`}
          </span>
        </div>
      </div>
    </div>
  );
}
