import type { MessageReferencePart, Task, TaskIntervention, ThreadReply } from "@alcuin/contracts";
import { argumentFields, taskApprovalRecord } from "../approvals/approval-model.ts";

export type StepResult = {
  id: string;
  ordinal: number;
  title: string;
  content: string;
  runId: string | null;
  attemptId: string | null;
  messageId: string | null;
  completedReply: boolean;
  needsFullText: boolean;
  hasSources: boolean;
};

// A reserved step, a matching title, or a retry of the same step isn't a
// delivery receipt for this reply. Both directions use this exact join.
export function guidanceMatchesReply(taskId: string, item: TaskIntervention, step: StepResult) {
  return item.task_id === taskId && item.kind !== "interrupt" && item.status === "applied"
    && step.completedReply && !!step.attemptId && !!step.runId
    && (!item.requested_step_id || item.requested_step_id === step.id)
    && item.target_step_id === step.id && item.target_attempt_id === step.attemptId
    && item.target_run_id === step.runId;
}

function validId(id: unknown): id is string {
  return typeof id === "string" && id.length > 0 && id.trim() === id;
}

export function matchesStepReply(step: Pick<StepResult, "completedReply" | "content" | "messageId" | "runId">, threadId: string, reply: ThreadReply) {
  return step.completedReply && validId(threadId) && reply.thread_id === threadId
    && validId(step.runId) && reply.run_id === step.runId
    && validId(reply.message_id) && (!step.messageId || reply.message_id === step.messageId)
    && typeof reply.text === "string" && !!reply.text.trim() && reply.text.startsWith(step.content);
}

function uniqueIds(ids: unknown[]) {
  const seen = new Set<string>();
  const unique = new Set<string>();
  for (const id of ids) {
    if (!validId(id)) continue;
    if (seen.has(id)) unique.delete(id);
    else unique.add(id);
    seen.add(id);
  }
  return unique;
}

export function availableStepReplies(task: Task): StepResult[] {
  if (!validId(task.id) || !validId(task.thread_id) || task.plan.task_id !== task.id) return [];
  const steps = task.plan.steps;
  // The reply endpoint only receives the thread and run. Include stale and
  // unfinished attempts in ambiguity checks even though they aren't readable.
  const attempts = steps.flatMap(step => step.attempts);
  const stepIds = uniqueIds(steps.map(step => step.id));
  const attemptIds = uniqueIds(attempts.map(attempt => attempt.id));
  const runIds = uniqueIds(attempts.map(attempt => attempt.run_id));
  const result = task.status === "completed" ? taskResultModel(task) : null;
  const saved = new Map(result?.steps.map(step => [step.id, step]));
  if (result?.source) saved.set(result.source.id, result.source);

  const replies: StepResult[] = [];
  for (const step of steps) {
    const attempt = step.attempts.at(-1);
    if (step.status !== "completed" || step.task_id !== task.id || !stepIds.has(step.id)
      || attempt?.status !== "completed" || attempt.task_id !== task.id || attempt.step_id !== step.id
      || !attemptIds.has(attempt.id) || !attempt.run_id || !runIds.has(attempt.run_id)) continue;
    if (task.status === "completed") {
      const reply = saved.get(step.id);
      if (reply?.completedReply) replies.push(reply);
      continue;
    }
    // Intermediate results and checkpoints can predate a retry. Only load
    // the original reply on demand, without borrowing a saved preview.
    replies.push({
      id: step.id, ordinal: step.ordinal, title: step.title, content: "",
      runId: attempt.run_id, attemptId: attempt.id, messageId: null, completedReply: true, needsFullText: true,
      hasSources: step.evidence.some(item => item.kind === "citation" && item.task_id === task.id
        && item.step_id === step.id && item.attempt_id === attempt.id),
    });
  }
  return replies.sort((a, b) => a.ordinal - b.ordinal);
}

export function answerStepLabel(replies: StepResult[], part: MessageReferencePart, locale: "en" | "zh") {
  const step = replies.find(reply => reply.runId === part.run_id);
  if (!step) return;
  const number = step.ordinal + 1;
  return (locale === "zh" ? `第 ${number} 步` : `Step ${number}`) + " · " + step.title;
}

export type ResultDecision = { id: string; at?: string | null } & (
  | { kind: "question"; question: string; skipped: boolean; answer: string | null;
    reference?: MessageReferencePart; stepLabel?: string }
  | { kind: "action"; title: string; tool: string; note?: string | null; decision: "approved" | "denied";
      preview?: { fields: ReturnType<typeof argumentFields>; partial: boolean };
      outcome: "succeeded" | "failed" | "unconfirmed" | null }
);

// The reader can be scoped to a single quoted result. Never borrow decisions
// from a sibling, an earlier attempt, or a step that simply has the same title.
export function resultDecisionGroups(task: Task, visible: (StepResult | undefined)[], locale: "en" | "zh" = "en") {
  const groups: { step: StepResult; entries: ResultDecision[] }[] = [];
  let earlierReplies: StepResult[] | undefined;
  for (const step of visible) {
    if (!step?.completedReply || !step.runId || !step.attemptId) continue;
    const entries: ResultDecision[] = [];
    const matches = (item: { step_id: string; attempt_id: string; run_id: string }) =>
      item.step_id === step.id && item.attempt_id === step.attemptId && item.run_id === step.runId;
    for (const input of task.clarifications ?? []) {
      if (!matches(input) || (input.status !== "answered" && input.status !== "skipped")) continue;
      const reference = input.status === "answered" && input.step_reference;
      entries.push({ kind: "question", id: input.id, at: input.answered_at, question: input.question,
        ...(reference && reference.thread_id === task.thread_id && reference.role === "assistant" && reference.run_id !== input.run_id
          ? { reference, stepLabel: answerStepLabel(earlierReplies ??= availableStepReplies(task), reference, locale) } : {}),
        skipped: input.status === "skipped", answer: input.status === "answered" ? input.answer : null });
    }
    for (const action of task.approvals ?? []) {
      const { decision, state } = action;
      if (!matches(action) || state === "pending" || (decision !== "approved" && decision !== "denied")) continue;
      const outcome = state === "succeeded" || state === "failed" ? state : "unconfirmed";
      // Only the Task API's bounded display projection is eligible for review.
      // Legacy records without a preview flag must not fall back to raw tool data.
      const record = taskApprovalRecord(action);
      const labels = record.labels?.[locale];
      const preview = typeof action.arguments_partial === "boolean"
        ? { fields: argumentFields(record.arguments, labels?.fields), partial: record.partial } : undefined;
      entries.push({ kind: "action", id: action.id, at: action.decided_at, title: labels?.title || action.title, tool: action.tool,
        note: action.note, decision, outcome: decision === "approved" ? outcome : null, preview });
    }
    if (!entries.length) continue;
    const time = (item: ResultDecision) => Date.parse(item.at ?? "") || 0;
    entries.sort((a, b) => time(a) - time(b));
    groups.push({ step, entries });
  }
  return groups.sort((a, b) => a.step.ordinal - b.step.ordinal);
}

export function taskResultModel(task: Task) {
  const result = task.result;
  if (!result) return null;
  const title = typeof result.title === "string" ? result.title : undefined;
  const steps: StepResult[] = [];
  for (const saved of Array.isArray(result.steps) ? result.steps : []) {
    if (!saved || typeof saved !== "object" || typeof saved.summary !== "string" || !saved.summary.trim()) continue;
    const step = task.plan.steps.find(item => item.id === saved.step_id && item.task_id === task.id);
    if (!step || steps.some(item => item.id === step.id)) continue;
    const attempt = typeof saved.run_id === "string" && saved.run_id
      ? step.attempts.find(item => item.run_id === saved.run_id && item.step_id === step.id && item.task_id === task.id)
      : undefined;
    const completedReply = task.status === "completed" && step.status === "completed"
      && attempt?.status === "completed" && attempt === step.attempts.at(-1);
    steps.push({
      id: step.id, ordinal: step.ordinal, title: step.title, content: saved.summary,
      runId: attempt?.run_id ?? null,
      attemptId: completedReply ? attempt.id : null,
      messageId: typeof saved.message_id === "string" ? saved.message_id : null,
      completedReply,
      // Existing results predate the truncation flag. Python sliced at 4,000 code points.
      needsFullText: saved.summary_truncated === true
        || (saved.summary_truncated == null && [...saved.summary].length === 4000),
      hasSources: Boolean(attempt && step.evidence.some(item => item.kind === "citation" && item.attempt_id === attempt.id)),
    });
  }
  const summary = typeof result.summary === "string" && result.summary.trim() ? result.summary : null;
  const custom = typeof result.content === "string";
  const content = typeof result.content === "string" ? result.content : summary ?? JSON.stringify(result, null, 2);
  const contentType = custom ? (typeof result.content_type === "string" ? result.content_type : "text/markdown")
    : summary ? "text/markdown" : "application/json";
  // Older snapshots predate summary_run_id. Repeated text alone cannot identify a retrieval.
  const matches = custom || !summary ? [] : steps.filter(item => item.content === summary);
  const source = result.summary_run_id === undefined
    ? (matches.length === 1 ? matches[0] : undefined)
    : matches.find(item => item.runId && item.runId === result.summary_run_id);

  return { title, content, contentType, source, steps: steps.filter(item => item !== source) };
}
