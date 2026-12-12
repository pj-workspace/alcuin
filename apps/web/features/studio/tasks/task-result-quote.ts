import type { MessageReferencePart } from "@alcuin/contracts";
import type { StepResult } from "./task-result-model";

export type ResultQuoteLanding = { part: MessageReferencePart; stepId: string };

export function quotedResultStep(threadId: string, steps: (StepResult | undefined)[], { part, stepId }: ResultQuoteLanding) {
  if (part.role !== "assistant" || part.thread_id !== threadId || !part.run_id) return;
  return steps.find(step => step?.completedReply && step.id === stepId && step.runId === part.run_id);
}

export function resultQuoteOffsets(text: string, { start, end, excerpt }: MessageReferencePart) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start
    || end > text.length || typeof excerpt !== "string" || !excerpt.trim()) return null;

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

// A missing initial range would let the picker select the whole reply. Require
// a fresh selection if the saved passage cannot be represented exactly.
export function resultQuoteSelection(text: string, part: MessageReferencePart, limit: number) {
  const offsets = resultQuoteOffsets(text, part);
  const { start, end } = part;
  const splitsNewline = (at: number) => text[at - 1] === "\r" && text[at] === "\n";
  const range = offsets && end - start <= limit && !splitsNewline(offsets.from) && !splitsNewline(offsets.to)
    ? { start, end } : { start: 0, end: 0 };
  return { offsets, range };
}
