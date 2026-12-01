import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChatThreadDetailDto,
  ChatThreadDto,
  CoachSendMessageResponseDto,
  CoachThreadContext,
  CurrentPlanDto,
} from "@trailblazer/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ProposalCard } from "../components/ProposalCard";
import { Badge, Button, Card, inputClass } from "../components/ui";
import { api } from "../lib/api";
import { fmtDate } from "../lib/format";

const QUICK_PROMPTS = [
  "Next week is super busy — can we cap training at 4 hours?",
  "I'm feeling a niggle in my left knee on downhills. How should we adapt?",
  "Can we swap my long run to a different day this week?",
  "I'm feeling fatigued — let's turn this week into a recovery week.",
];

export function ChatPage() {
  const qc = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeThreadId, setActiveThreadId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [showThreads, setShowThreads] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const urlContext = useMemo<CoachThreadContext | null>(() => {
    const weekStart = searchParams.get("week") ?? undefined;
    const workoutParam = searchParams.get("workout");
    const injuryParam = searchParams.get("injury");
    const workoutId = workoutParam && Number.isInteger(Number(workoutParam)) ? Number(workoutParam) : undefined;
    const injuryId = injuryParam && Number.isInteger(Number(injuryParam)) ? Number(injuryParam) : undefined;
    if (!weekStart && !workoutId && !injuryId) return null;
    return { weekStart, workoutId, injuryId };
  }, [searchParams]);

  const planQuery = useQuery({
    queryKey: ["plan", "current"],
    queryFn: () => api<CurrentPlanDto>("/plan/current"),
  });

  const threadsQuery = useQuery({
    queryKey: ["coach", "threads"],
    queryFn: () => api<{ threads: ChatThreadDto[] }>("/coach/threads"),
  });

  // Select the most recent thread when no URL context is forcing a fresh chat.
  useEffect(() => {
    if (urlContext) return;
    if (activeThreadId !== null) return;
    const first = threadsQuery.data?.threads[0];
    if (first) setActiveThreadId(first.id);
  }, [threadsQuery.data, activeThreadId, urlContext]);

  const threadDetailQuery = useQuery({
    queryKey: ["coach", "thread", activeThreadId],
    queryFn: () => api<ChatThreadDetailDto>(`/coach/threads/${activeThreadId}`),
    enabled: activeThreadId !== null,
  });

  const deleteThread = useMutation({
    mutationFn: (id: number) => api(`/coach/threads/${id}`, { method: "DELETE" }),
    onSuccess: (_res, id) => {
      qc.invalidateQueries({ queryKey: ["coach", "threads"] });
      if (activeThreadId === id) setActiveThreadId(null);
    },
  });

  const sendMessage = useMutation({
    mutationFn: async (text: string) => {
      let threadId = activeThreadId;
      if (threadId === null) {
        const created = await api<ChatThreadDto>("/coach/threads", {
          method: "POST",
          body: JSON.stringify({
            ...(urlContext ? { context: urlContext } : {}),
          }),
        });
        threadId = created.id;
        setActiveThreadId(created.id);
        if (urlContext) setSearchParams({}, { replace: true });
      }
      return api<CoachSendMessageResponseDto>(`/coach/threads/${threadId}/messages`, {
        method: "POST",
        body: JSON.stringify({
          message: text,
          ...(urlContext ? { context: urlContext } : {}),
        }),
      });
    },
    onSuccess: (res) => {
      setError(null);
      setDraft("");
      setActiveThreadId(res.thread.id);
      qc.invalidateQueries({ queryKey: ["coach", "threads"] });
      qc.invalidateQueries({ queryKey: ["coach", "thread", res.thread.id] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Could not reach the Coach");
    },
  });

  const messages = threadDetailQuery.data?.messages ?? [];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, sendMessage.isPending]);

  const activeContext = urlContext ?? threadDetailQuery.data?.thread.context ?? null;
  const focusedWorkout = useMemo(() => {
    if (!activeContext?.workoutId || !planQuery.data) return null;
    for (const w of planQuery.data.weeks) {
      const found = w.workouts.find((wo) => wo.id === activeContext.workoutId);
      if (found) return found;
    }
    return null;
  }, [activeContext, planQuery.data]);

  const focusedInjury = useMemo(() => {
    if (!activeContext?.injuryId || !planQuery.data) return null;
    return planQuery.data.injuries.find((i) => i.id === activeContext.injuryId) ?? null;
  }, [activeContext, planQuery.data]);

  function startNewChat() {
    setActiveThreadId(null);
    setError(null);
    setShowThreads(false);
    if (urlContext) setSearchParams({}, { replace: true });
  }

  function handleSend(text?: string) {
    const content = (text ?? draft).trim();
    if (!content || sendMessage.isPending) return;
    sendMessage.mutate(content);
  }

  const threads = threadsQuery.data?.threads ?? [];

  return (
    <section className="flex flex-col space-y-3 pt-2 pb-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">Coach</h1>
          <p className="text-xs text-rock">Discuss busy weeks, fatigue, or injuries to adapt your plan</p>
        </div>
        <div className="flex gap-1.5">
          {threads.length > 0 && (
            <Button
              variant="secondary"
              className="min-h-9 px-3 text-xs"
              onClick={() => setShowThreads((v) => !v)}
            >
              History ({threads.length})
            </Button>
          )}
          <Button variant="secondary" className="min-h-9 px-3 text-xs" onClick={startNewChat}>
            + New
          </Button>
        </div>
      </div>

      {showThreads && threads.length > 0 && (
        <Card className="p-2.5 space-y-1">
          <div className="px-1 text-xs font-medium text-rock">Recent conversations</div>
          <ul className="max-h-48 overflow-y-auto space-y-1">
            {threads.map((t) => (
              <li
                key={t.id}
                className={`flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-sm ${
                  t.id === activeThreadId ? "bg-pine/10 font-medium text-pine" : "hover:bg-black/5"
                }`}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => {
                    setActiveThreadId(t.id);
                    setShowThreads(false);
                    if (urlContext) setSearchParams({}, { replace: true });
                  }}
                >
                  {t.title}
                </button>
                <button
                  type="button"
                  aria-label="Delete conversation"
                  className="shrink-0 px-1.5 text-xs text-rock hover:text-ember"
                  onClick={() => deleteThread.mutate(t.id)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {!planQuery.isPending && !planQuery.data?.plan && (
        <Card className="flex items-center justify-between gap-3 text-sm">
          <span className="text-rock">No active training plan yet — create one so the Coach can adapt it.</span>
          <Link to="/plan/new" className="shrink-0 font-medium text-pine underline">
            Create plan
          </Link>
        </Card>
      )}

      {activeContext && (
        <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-pine/20 bg-pine/5 px-3 py-2 text-xs">
          <span className="font-medium text-pine">Context:</span>
          {activeContext.weekStart && (
            <Badge tone="accent">Week of {fmtDate(activeContext.weekStart, { day: "numeric", month: "short" })}</Badge>
          )}
          {focusedWorkout && <Badge tone="neutral">{focusedWorkout.title}</Badge>}
          {focusedInjury && <Badge tone="warn">{focusedInjury.bodyPart}</Badge>}
        </div>
      )}

      {messages.length === 0 && !sendMessage.isPending && (
        <Card className="space-y-3">
          <p className="text-sm text-neutral-700 dark:text-neutral-200">
            Tell me what&apos;s going on with your week or body. I&apos;ll review your plan, recent workouts, and
            injuries, then propose specific changes you can review before applying.
          </p>
          <div className="flex flex-wrap gap-2">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => handleSend(prompt)}
                className="rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 text-left text-xs text-neutral-700 transition hover:border-pine/40 hover:bg-pine/5"
              >
                {prompt}
              </button>
            ))}
          </div>
        </Card>
      )}

      <div className="space-y-3">
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                m.role === "user"
                  ? "bg-pine text-white"
                  : "border border-black/10 bg-white text-neutral-900 shadow-sm dark:border-white/10 dark:bg-neutral-900 dark:text-neutral-100"
              }`}
            >
              <div className="whitespace-pre-wrap">{m.text}</div>
              {m.proposal && activeThreadId !== null && (
                <ProposalCard proposal={m.proposal} threadId={activeThreadId} />
              )}
            </div>
          </div>
        ))}

        {sendMessage.isPending && (
          <div className="flex justify-start">
            <div className="rounded-2xl border border-black/10 bg-white px-3.5 py-2.5 text-sm text-rock shadow-sm">
              Coach is reviewing your plan…
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div className="rounded-xl border border-ember/30 bg-ember/5 px-3 py-2 text-xs text-ember">
          {error}
        </div>
      )}

      <form
        className="sticky bottom-18 flex items-end gap-2 rounded-2xl border border-black/10 bg-white p-2 shadow-sm dark:border-white/10 dark:bg-neutral-900"
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
      >
        <textarea
          rows={2}
          className={`${inputClass} min-h-11 resize-none border-0 bg-transparent py-2 text-sm focus:ring-0`}
          placeholder="e.g. Busy next week (max 4h) or left knee feels tight…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              handleSend();
            }
          }}
        />
        <Button type="submit" className="min-h-10 shrink-0 px-4" disabled={!draft.trim() || sendMessage.isPending}>
          Send
        </Button>
      </form>
    </section>
  );
}
