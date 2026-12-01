import {
  coachCreateThreadSchema,
  coachSendMessageSchema,
  planChangeSetSchema,
  type ChatMessageDto,
  type ChatThreadDetailDto,
  type ChatThreadDto,
  type CoachSendMessageResponseDto,
  type CoachThreadContext,
  type PlanProposalDto,
  type ProposalDiffItemDto,
} from "@trailblazer/shared";
import { asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { chatMessages, chatThreads, planProposals } from "../db/schema";
import type { AppEnv } from "../env";
import { recordAiUsage } from "../lib/aiUsage";
import { buildCoachContext, generateCoachReply } from "../lib/coachAi";
import { getDb } from "../lib/db";
import { AiNotConfiguredError, DEFAULT_GEMINI_MODEL, GeminiApiError } from "../lib/foodAi";
import { applyPlanChangeSet, sanitizeAndPreviewChangeSet } from "../lib/planPatch";
import { parseBody } from "../lib/validate";

export const coachRoutes = new Hono<AppEnv>();

function toThreadDto(row: typeof chatThreads.$inferSelect): ChatThreadDto {
  return {
    id: row.id,
    title: row.title,
    context: (row.context as CoachThreadContext | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toProposalDto(row: typeof planProposals.$inferSelect): PlanProposalDto {
  return {
    id: row.id,
    threadId: row.threadId,
    messageId: row.messageId,
    planId: row.planId,
    summary: row.summary,
    changes: row.changes as PlanProposalDto["changes"],
    preview: (row.preview as ProposalDiffItemDto[]) ?? [],
    status: row.status,
    appliedAt: row.appliedAt,
    createdAt: row.createdAt,
  };
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && "text" in content && typeof (content as { text?: unknown }).text === "string") {
    return (content as { text: string }).text;
  }
  return "";
}

function deriveThreadTitle(message: string): string {
  const cleaned = message.replace(/\s+/g, " ").trim();
  if (cleaned.length <= 52) return cleaned;
  return `${cleaned.slice(0, 49).trimEnd()}…`;
}

coachRoutes.get("/coach/threads", async (c) => {
  const db = getDb(c.env.DB);
  const rows = await db
    .select()
    .from(chatThreads)
    .orderBy(desc(chatThreads.updatedAt), desc(chatThreads.id))
    .limit(30);
  return c.json({ threads: rows.map(toThreadDto) });
});

coachRoutes.post("/coach/threads", async (c) => {
  const body = await parseBody(c, coachCreateThreadSchema);
  if (!body.ok) return body.res;

  const now = new Date().toISOString();
  const inserted = await getDb(c.env.DB)
    .insert(chatThreads)
    .values({
      title: body.data.title ?? "New coaching chat",
      context: body.data.context ?? null,
      updatedAt: now,
    })
    .returning()
    .get();

  return c.json(toThreadDto(inserted), 201);
});

coachRoutes.get("/coach/threads/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);

  const db = getDb(c.env.DB);
  const thread = await db.select().from(chatThreads).where(eq(chatThreads.id, id)).get();
  if (!thread) return c.json({ error: "not found" }, 404);

  const [msgRows, proposalRows] = await Promise.all([
    db.select().from(chatMessages).where(eq(chatMessages.threadId, id)).orderBy(asc(chatMessages.id)),
    db.select().from(planProposals).where(eq(planProposals.threadId, id)).orderBy(asc(planProposals.id)),
  ]);

  const proposalByMessage = new Map<number, PlanProposalDto>();
  for (const p of proposalRows) {
    proposalByMessage.set(p.messageId, toProposalDto(p));
  }

  const messages: ChatMessageDto[] = msgRows.map((m) => ({
    id: m.id,
    threadId: m.threadId,
    role: m.role,
    text: extractMessageText(m.content),
    proposal: proposalByMessage.get(m.id) ?? null,
    createdAt: m.createdAt,
  }));

  return c.json({
    thread: toThreadDto(thread),
    messages,
  } satisfies ChatThreadDetailDto);
});

coachRoutes.delete("/coach/threads/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);
  const deleted = await getDb(c.env.DB)
    .delete(chatThreads)
    .where(eq(chatThreads.id, id))
    .returning({ id: chatThreads.id })
    .get();
  if (!deleted) return c.json({ error: "not found" }, 404);
  return c.json({ ok: true });
});

coachRoutes.post("/coach/threads/:id/messages", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);

  const body = await parseBody(c, coachSendMessageSchema);
  if (!body.ok) return body.res;

  const db = getDb(c.env.DB);
  const thread = await db.select().from(chatThreads).where(eq(chatThreads.id, id)).get();
  if (!thread) return c.json({ error: "not found" }, 404);

  const mergedContext: CoachThreadContext | null =
    body.data.context ?? (thread.context as CoachThreadContext | null) ?? null;

  const existingMessages = await db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.threadId, id))
    .orderBy(asc(chatMessages.id));

  const history = existingMessages.map((m) => ({
    role: m.role,
    text: extractMessageText(m.content),
  }));

  const contextBundle = await buildCoachContext(c.env.DB, mergedContext);

  let aiResult;
  try {
    aiResult = await generateCoachReply(c.env, {
      contextText: contextBundle.contextText,
      history,
      userMessage: body.data.message,
    });
    await recordAiUsage(c.env.DB, {
      operation: "coach_chat",
      model: aiResult.model,
      promptTokens: aiResult.usage.promptTokens,
      outputTokens: aiResult.usage.outputTokens,
      totalTokens: aiResult.usage.totalTokens,
      status: "ok",
    });
  } catch (err) {
    const model = c.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
    if (err instanceof AiNotConfiguredError) {
      return c.json({ error: err.message }, 503);
    }
    if (err instanceof GeminiApiError) {
      await recordAiUsage(c.env.DB, {
        operation: "coach_chat",
        model,
        status: err.status === 429 ? "rate_limited" : "error",
      });
      const status = err.status === 429 ? 429 : 502;
      return c.json({ error: err.message }, status);
    }
    await recordAiUsage(c.env.DB, { operation: "coach_chat", model, status: "error" });
    throw err;
  }

  const now = new Date().toISOString();
  const userRow = await db
    .insert(chatMessages)
    .values({
      threadId: id,
      role: "user",
      content: { text: body.data.message },
    })
    .returning()
    .get();

  const assistantRow = await db
    .insert(chatMessages)
    .values({
      threadId: id,
      role: "assistant",
      content: { text: aiResult.reply },
    })
    .returning()
    .get();

  let proposalDto: PlanProposalDto | null = null;
  if (aiResult.proposal && contextBundle.planId !== null) {
    const { sanitized, preview } = await sanitizeAndPreviewChangeSet(
      c.env.DB,
      contextBundle.planId,
      aiResult.proposal,
    );
    if (sanitized.ops.length > 0) {
      const propRow = await db
        .insert(planProposals)
        .values({
          threadId: id,
          messageId: assistantRow.id,
          planId: contextBundle.planId,
          summary: sanitized.summary,
          changes: sanitized,
          preview,
          status: "pending",
        })
        .returning()
        .get();
      proposalDto = toProposalDto(propRow);
    }
  }

  const shouldRetitle = existingMessages.length === 0 && (thread.title === "New chat" || thread.title === "New coaching chat");
  const updatedThread = await db
    .update(chatThreads)
    .set({
      ...(shouldRetitle ? { title: deriveThreadTitle(body.data.message) } : {}),
      ...(body.data.context ? { context: mergedContext } : {}),
      updatedAt: now,
    })
    .where(eq(chatThreads.id, id))
    .returning()
    .get();

  return c.json({
    userMessage: {
      id: userRow.id,
      threadId: id,
      role: "user",
      text: body.data.message,
      proposal: null,
      createdAt: userRow.createdAt,
    },
    assistantMessage: {
      id: assistantRow.id,
      threadId: id,
      role: "assistant",
      text: aiResult.reply,
      proposal: proposalDto,
      createdAt: assistantRow.createdAt,
    },
    thread: toThreadDto(updatedThread ?? thread),
  } satisfies CoachSendMessageResponseDto);
});

coachRoutes.post("/coach/proposals/:id/apply", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);

  const db = getDb(c.env.DB);
  const proposal = await db.select().from(planProposals).where(eq(planProposals.id, id)).get();
  if (!proposal) return c.json({ error: "not found" }, 404);
  if (proposal.status !== "pending") {
    return c.json({ error: `Proposal is already ${proposal.status}.` }, 409);
  }

  const parsed = planChangeSetSchema.safeParse(proposal.changes);
  if (!parsed.success) {
    return c.json({ error: "Invalid stored proposal changes." }, 400);
  }

  const { appliedCount } = await applyPlanChangeSet(c.env.DB, proposal.planId, parsed.data);
  const now = new Date().toISOString();
  const updated = await db
    .update(planProposals)
    .set({ status: "applied", appliedAt: now })
    .where(eq(planProposals.id, id))
    .returning()
    .get();

  return c.json({ ok: true, appliedCount, proposal: updated ? toProposalDto(updated) : null });
});

coachRoutes.post("/coach/proposals/:id/discard", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isInteger(id)) return c.json({ error: "bad id" }, 400);

  const db = getDb(c.env.DB);
  const proposal = await db.select().from(planProposals).where(eq(planProposals.id, id)).get();
  if (!proposal) return c.json({ error: "not found" }, 404);
  if (proposal.status !== "pending") {
    return c.json({ error: `Proposal is already ${proposal.status}.` }, 409);
  }

  const updated = await db
    .update(planProposals)
    .set({ status: "discarded" })
    .where(eq(planProposals.id, id))
    .returning()
    .get();

  return c.json({ ok: true, proposal: updated ? toProposalDto(updated) : null });
});
