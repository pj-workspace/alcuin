import type { Task, ThreadReply } from "@alcuin/contracts";

export type StepResult = {
  id: string;
  ordinal: number;
  title: string;
  content: string;
  runId: string | null;
  messageId: string | null;
  completedReply: boolean;
  needsFullText: boolean;
  hasSources: boolean;
};

export function matchesStepReply(step: Pick<StepResult, "completedReply" | "content" | "messageId" | "runId">, threadId: string, reply: ThreadReply) {
  return step.completedReply && reply.thread_id === threadId && reply.run_id === step.runId
    && Boolean(reply.message_id) && (!step.messageId || reply.message_id === step.messageId)
    && typeof reply.text === "string" && reply.text.startsWith(step.content);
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
