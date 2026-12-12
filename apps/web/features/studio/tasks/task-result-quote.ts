import type { MessageReferencePart } from "@alcuin/contracts";
import type { StepResult } from "./task-result-model";

export type ResultQuoteLanding = { part: MessageReferencePart; stepId: string };

export function quotedResultStep(threadId: string, steps: (StepResult | undefined)[], { part, stepId }: ResultQuoteLanding) {
  if (part.role !== "assistant" || part.thread_id !== threadId || !part.run_id) return;
  return steps.find(step => step?.completedReply && step.id === stepId && step.runId === part.run_id);
}

export function resultQuoteOffsets(text: string, { start, end, excerpt }: MessageReferencePart) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start
    || end > text.length || !excerpt.trim()) return null;

  // Saved positions count code points. Markdown source runs use UTF-16.
  let index = 0, from = 0, to = 0;
  for (const char of text) {
    if (index === start) from = to;
    to += char.length;
    if (++index === end) break;
  }
  if (index !== end || text.slice(from, to) !== excerpt) return null;
  return { from, to };
}
