import type { ExecutionEvent, MessageCorrectionHit, MessageCorrections, MessageReferencePart, ThreadReply } from "@alcuin/contracts";
import type { ReplyCorrectionRecord } from "./reply-correction-history.ts";
import type { ConversationTurn } from "./thread-session-reducer.ts";

/** A lookup describes one precise occurrence, even if the same words appear twice. */
export function checkedCorrections(part: MessageReferencePart, result: MessageCorrections) {
  const source = result?.reference;
  if (source?.type !== "message_reference" || source.role !== "assistant" || part.role !== "assistant" ||
    source.thread_id !== part.thread_id || source.run_id !== part.run_id ||
    source.start !== part.start || source.end !== part.end || source.excerpt !== part.excerpt ||
    source.created_at !== part.created_at || !Array.isArray(result.corrections)) return;
  const ids = new Set([part.run_id]);
  for (const hit of result.corrections) {
    if (!hit || typeof hit.run_id !== "string" || !hit.run_id.trim() || ids.has(hit.run_id) ||
      typeof hit.instruction !== "string" || !hit.instruction.trim() ||
      typeof hit.created_at !== "string" || !Number.isFinite(Date.parse(hit.created_at)) ||
      !Number.isSafeInteger(hit.start) || !Number.isSafeInteger(hit.end) || hit.start < 0 ||
      hit.start >= hit.end || hit.end - hit.start > 1200 || hit.start >= part.end || hit.end <= part.start) return;
    ids.add(hit.run_id);
  }
  return result.corrections;
}

export function stillCorrects(part: MessageReferencePart, result: MessageCorrections, selected: MessageCorrectionHit) {
  return checkedCorrections(part, result)?.some(hit => hit.run_id === selected.run_id &&
    hit.start === selected.start && hit.end === selected.end && hit.created_at === selected.created_at &&
    hit.instruction === selected.instruction) ?? false;
}

// An updated quote keeps the source chat, even when the question lives elsewhere.
// Recheck the exact edit and the preview of the new selection together.
export function verifiedCorrectionQuote(original: MessageReferencePart, result: MessageCorrections,
  selected: MessageCorrectionHit, preview: MessageReferencePart) {
  return preview.type === "message_reference" && preview.role === "assistant" &&
    preview.thread_id === original.thread_id && preview.run_id === selected.run_id &&
    preview.created_at === selected.created_at && stillCorrects(original, result, selected);
}

export function verifiedReply(reply: ThreadReply, threadId: string, runId: string) {
  return reply?.thread_id === threadId && reply.run_id === runId &&
    typeof reply.message_id === "string" && !!reply.message_id.trim() &&
    typeof reply.text === "string" && !!reply.text.trim();
}

// Build just the two reading panes. Never hydrate a foreign conversation into
// the active session or fetch the original question, its attachments or tools.
export function correctionPair(part: MessageReferencePart, hit: MessageCorrectionHit,
  before: ThreadReply, after: ThreadReply, events: ExecutionEvent[]): ReplyCorrectionRecord | undefined {
  if (!verifiedReply(before, part.thread_id, part.run_id) || !verifiedReply(after, part.thread_id, hit.run_id) ||
    before.message_id === after.message_id || !checkedCorrections(part, { reference: part, corrections: [hit] })) return;
  const points = Array.from(before.text);
  if (hit.end > points.length || part.end > points.length || points.slice(part.start, part.end).join("") !== part.excerpt) return;
  const excerpt = points.slice(hit.start, hit.end).join("");
  if (!excerpt.trim()) return;
  const reference: MessageReferencePart = {
    type: "message_reference", thread_id: part.thread_id, thread_title: part.thread_title, run_id: part.run_id,
    role: "assistant", created_at: part.created_at, start: hit.start, end: hit.end, excerpt,
  };
  function pane(reply: ThreadReply, createdAt: string, input: string): ConversationTurn {
    return {
      id: reply.message_id, runId: reply.run_id, input, createdAt, assistantText: reply.text,
      status: "completed", optimistic: false, hasSavedReply: true, attachments: [],
      events: events.filter(event => event.run_id === reply.run_id && event.type === "citation.created"),
    };
  }
  return {
    original: pane(before, part.created_at, ""),
    revised: { ...pane(after, hit.created_at, hit.instruction), replyCorrectionRunId: part.run_id },
    reference, depth: 1,
  };
}
