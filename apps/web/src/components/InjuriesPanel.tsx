import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  INJURY_SEVERITIES,
  INJURY_STATUSES,
  type InjuryDto,
  type InjurySeverity,
  type InjuryStatus,
} from "@trailblazer/shared";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../lib/api";
import { Badge, Button, Card, Field, inputClass } from "./ui";

const SEVERITY_LABEL: Record<InjurySeverity, string> = {
  niggle: "Niggle",
  mild: "Mild",
  moderate: "Moderate",
  severe: "Severe",
};

const STATUS_LABEL: Record<InjuryStatus, string> = {
  active: "Active",
  monitoring: "Monitoring",
  resolved: "Resolved",
};

interface FormState {
  id: number | null;
  bodyPart: string;
  severity: InjurySeverity;
  status: InjuryStatus;
  restrictions: string;
  notes: string;
}

const EMPTY_FORM: FormState = {
  id: null,
  bodyPart: "",
  severity: "niggle",
  status: "active",
  restrictions: "",
  notes: "",
};

export function InjuriesPanel({ injuries }: { injuries: InjuryDto[] }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [formOpen, setFormOpen] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);

  const active = injuries.filter((i) => i.status !== "resolved");
  const resolved = injuries.filter((i) => i.status === "resolved");

  const save = useMutation({
    mutationFn: async (f: FormState) => {
      const payload = {
        bodyPart: f.bodyPart.trim(),
        severity: f.severity,
        status: f.status,
        restrictions: f.restrictions.trim(),
        notes: f.notes.trim(),
      };
      if (f.id) {
        return api<InjuryDto>(`/injuries/${f.id}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      return api<InjuryDto>("/injuries", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["plan", "current"] });
      setFormOpen(false);
      setForm(EMPTY_FORM);
      setError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : "Could not save injury"),
  });

  const quickStatus = useMutation({
    mutationFn: ({ id, status }: { id: number; status: InjuryStatus }) =>
      api(`/injuries/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["plan", "current"] }),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api(`/injuries/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["plan", "current"] }),
  });

  function openNew() {
    setForm(EMPTY_FORM);
    setError(null);
    setFormOpen(true);
  }

  function openEdit(item: InjuryDto) {
    setForm({
      id: item.id,
      bodyPart: item.bodyPart,
      severity: item.severity,
      status: item.status,
      restrictions: item.restrictions,
      notes: item.notes,
    });
    setError(null);
    setFormOpen(true);
  }

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">Body &amp; Injuries</h2>
          <p className="text-xs text-rock">
            {active.length > 0
              ? `${active.length} active ${active.length === 1 ? "flag" : "flags"} shared with your Coach`
              : "Log any niggle or injury so your Coach adapts workouts around it"}
          </p>
        </div>
        <Button variant="secondary" className="min-h-9 px-3 text-xs" onClick={openNew}>
          + Log niggle
        </Button>
      </div>

      {active.length > 0 && (
        <ul className="space-y-2">
          {active.map((item) => (
            <li
              key={item.id}
              className="rounded-xl border border-ember/25 bg-ember/5 p-3 text-sm space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{item.bodyPart}</span>
                    <Badge tone={item.severity === "moderate" || item.severity === "severe" ? "warn" : "neutral"}>
                      {SEVERITY_LABEL[item.severity]}
                    </Badge>
                    <Badge tone={item.status === "active" ? "warn" : "accent"}>
                      {STATUS_LABEL[item.status]}
                    </Badge>
                  </div>
                  {item.restrictions && (
                    <p className="text-xs text-neutral-700 dark:text-neutral-300">
                      Restrictions: {item.restrictions}
                    </p>
                  )}
                  {item.notes && <p className="text-xs text-rock">{item.notes}</p>}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  variant="secondary"
                  className="min-h-8 px-2.5 text-xs"
                  onClick={() => navigate(`/chat?injury=${item.id}`)}
                >
                  💬 Adapt with Coach
                </Button>
                <Button
                  variant="ghost"
                  className="min-h-8 px-2.5 text-xs"
                  onClick={() => openEdit(item)}
                >
                  Edit
                </Button>
                <Button
                  variant="ghost"
                  className="min-h-8 px-2.5 text-xs"
                  disabled={quickStatus.isPending}
                  onClick={() => quickStatus.mutate({ id: item.id, status: "resolved" })}
                >
                  Mark resolved
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {resolved.length > 0 && (
        <div>
          <button
            type="button"
            className="text-xs text-rock underline-offset-2 hover:underline"
            onClick={() => setShowResolved((v) => !v)}
          >
            {showResolved ? "Hide" : "Show"} {resolved.length} resolved
          </button>
          {showResolved && (
            <ul className="mt-2 space-y-1.5">
              {resolved.map((item) => (
                <li
                  key={item.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-black/10 px-3 py-2 text-xs text-rock dark:border-white/10"
                >
                  <span>
                    <span className="font-medium text-neutral-700 dark:text-neutral-200">{item.bodyPart}</span>
                    {item.resolvedAt ? ` · resolved ${item.resolvedAt}` : ""}
                  </span>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      className="rounded-lg px-2 py-1 hover:bg-black/5 dark:hover:bg-white/5"
                      onClick={() => quickStatus.mutate({ id: item.id, status: "monitoring" })}
                    >
                      Reopen
                    </button>
                    <button
                      type="button"
                      className="rounded-lg px-2 py-1 text-ember hover:bg-ember/10"
                      onClick={() => remove.mutate(item.id)}
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
          <div className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-2xl bg-white p-4 shadow-xl dark:bg-neutral-900 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold">{form.id ? "Edit injury / niggle" : "Log injury / niggle"}</h3>
              <button
                type="button"
                aria-label="Close"
                className="rounded-lg px-2 py-1 text-rock hover:bg-black/5"
                onClick={() => setFormOpen(false)}
              >
                ✕
              </button>
            </div>

            <Field label="Body area" hint="e.g. Left knee, Right Achilles, Lower back">
              <input
                type="text"
                className={inputClass}
                value={form.bodyPart}
                placeholder="Left knee"
                onChange={(e) => setForm({ ...form, bodyPart: e.target.value })}
              />
            </Field>

            <div className="grid grid-cols-2 gap-2">
              <Field label="Severity">
                <select
                  className={inputClass}
                  value={form.severity}
                  onChange={(e) => setForm({ ...form, severity: e.target.value as InjurySeverity })}
                >
                  {INJURY_SEVERITIES.map((s) => (
                    <option key={s} value={s}>
                      {SEVERITY_LABEL[s]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Status">
                <select
                  className={inputClass}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value as InjuryStatus })}
                >
                  {INJURY_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <Field label="Training restrictions" hint="What should the plan avoid or modify?">
              <input
                type="text"
                className={inputClass}
                value={form.restrictions}
                placeholder="Avoid steep downhill and high-impact running"
                onChange={(e) => setForm({ ...form, restrictions: e.target.value })}
              />
            </Field>

            <Field label="Notes">
              <textarea
                rows={2}
                className={`${inputClass} py-2`}
                value={form.notes}
                placeholder="Started after Sunday's descent; feels fine on flat cycling"
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
              />
            </Field>

            {error && <p className="text-xs text-ember">{error}</p>}

            <div className="flex gap-2 pt-1">
              <Button variant="ghost" className="flex-1" onClick={() => setFormOpen(false)}>
                Cancel
              </Button>
              <Button
                className="flex-1"
                disabled={save.isPending || !form.bodyPart.trim()}
                onClick={() => save.mutate(form)}
              >
                {save.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
