import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { PlanProposalDto, ProposalDiffItemDto } from "@trailblazer/shared";
import { useState } from "react";
import { api } from "../lib/api";
import { Badge, Button } from "./ui";

const KIND_ICON: Record<ProposalDiffItemDto["kind"], string> = {
  update_workout: "✏️",
  create_workout: "➕",
  delete_workout: "🗑️",
  update_week: "📅",
  upsert_injury: "🩹",
  resolve_injury: "✅",
};

export function ProposalCard({
  proposal,
  threadId,
}: {
  proposal: PlanProposalDto;
  threadId: number;
}) {
  const qc = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const apply = useMutation({
    mutationFn: () => api(`/coach/proposals/${proposal.id}/apply`, { method: "POST" }),
    onSuccess: () => {
      setError(null);
      qc.invalidateQueries({ queryKey: ["plan", "current"] });
      qc.invalidateQueries({ queryKey: ["coach", "thread", threadId] });
      qc.invalidateQueries({ queryKey: ["nutrition"] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not apply proposal"),
  });

  const discard = useMutation({
    mutationFn: () => api(`/coach/proposals/${proposal.id}/discard`, { method: "POST" }),
    onSuccess: () => {
      setError(null);
      qc.invalidateQueries({ queryKey: ["coach", "thread", threadId] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not discard proposal"),
  });

  const pending = proposal.status === "pending";
  const applied = proposal.status === "applied";

  return (
    <div className="mt-2.5 rounded-2xl border border-pine/25 bg-pine/[0.04] p-3 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-pine">Proposed plan changes</div>
          <div className="text-sm font-medium">{proposal.summary}</div>
        </div>
        <Badge tone={applied ? "accent" : pending ? "warn" : "neutral"}>
          {applied ? "Applied ✓" : pending ? "Pending" : "Discarded"}
        </Badge>
      </div>

      {proposal.preview.length > 0 && (
        <ul className="space-y-2">
          {proposal.preview.map((item, idx) => (
            <li
              key={idx}
              className="rounded-xl border border-black/10 bg-white px-3 py-2 text-xs space-y-1 dark:border-white/10 dark:bg-neutral-900"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-neutral-900 dark:text-neutral-100">
                  <span aria-hidden className="mr-1">
                    {KIND_ICON[item.kind]}
                  </span>
                  {item.title}
                </span>
                {item.subtitle && <span className="shrink-0 text-rock">{item.subtitle}</span>}
              </div>
              {item.before && (
                <div className="text-rock line-through">{item.before}</div>
              )}
              {item.after && (
                <div className="font-medium text-pine dark:text-emerald-300">→ {item.after}</div>
              )}
              {item.reason && <div className="text-rock italic">{item.reason}</div>}
            </li>
          ))}
        </ul>
      )}

      {error && <p className="text-xs text-ember">{error}</p>}

      {pending && (
        <div className="flex gap-2 pt-0.5">
          <Button
            className="min-h-9 flex-1 text-xs"
            disabled={apply.isPending || discard.isPending}
            onClick={() => apply.mutate()}
          >
            {apply.isPending ? "Applying…" : "Apply changes"}
          </Button>
          <Button
            variant="ghost"
            className="min-h-9 text-xs"
            disabled={apply.isPending || discard.isPending}
            onClick={() => discard.mutate()}
          >
            Discard
          </Button>
        </div>
      )}
    </div>
  );
}
