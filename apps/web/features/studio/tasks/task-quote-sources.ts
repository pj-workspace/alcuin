import type { MessageReferencePart, MessageReferencePointer } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer";

type QuoteTurn = Pick<ConversationTurn, "runId" | "status" | "optimistic" | "hasSavedMessageReferences" | "messageReferences">;
type QuoteSource = { runId: string; messageReference?: MessageReferencePointer; snippet: string | null };
export type TaskQuoteSourceIndex = ReadonlyMap<string, MessageReferencePart | null>;

// Streaming replaces the last turn many times. Keep the same selection until a
// completed task reply or a saved follow-up actually changes.
export function createTaskQuoteTurnSelector() {
  let selected: readonly ConversationTurn[] = [];
  return (turns: readonly ConversationTurn[]) => {
    const next = turns.filter(turn => turn.status === "completed" && !turn.optimistic
      && (turn.taskStep || turn.hasSavedMessageReferences));
    if (next.length !== selected.length || next.some((turn, i) => turn !== selected[i])) selected = next;
    return selected;
  };
}

// The event run owns the question. The pointer run owns the quoted reply.
function quoteKey(answerRunId: string, pointer: MessageReferencePointer) {
  const { thread_id, run_id, role, start, end } = pointer;
  if (role !== "assistant" || typeof thread_id !== "string" || !thread_id.trim()
    || typeof run_id !== "string" || !run_id.trim() || run_id === answerRunId
    || typeof answerRunId !== "string" || !answerRunId.trim()
    || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < 0 || end <= start || end - start > 1200) return;
  return JSON.stringify([answerRunId, thread_id, run_id, start, end]);
}

export function indexTaskQuoteSources(threadId: string, turns: readonly QuoteTurn[]): TaskQuoteSourceIndex {
  const index = new Map<string, MessageReferencePart | null>();
  for (const turn of turns) {
    if (turn?.optimistic !== false || turn.status !== "completed" || turn.hasSavedMessageReferences !== true
      || !turn.runId || !Array.isArray(turn.messageReferences)) continue;
    for (const part of turn.messageReferences) {
      if (part?.type !== "message_reference" || part.thread_id !== threadId) continue;
      const key = quoteKey(turn.runId, part);
      if (!key || typeof part.excerpt !== "string" || !part.excerpt.trim()
        || Array.from(part.excerpt).length !== part.end - part.start) continue;
      // Conflicting snapshots must stay ambiguous even if the same quote appears again.
      const previous = index.get(key);
      index.set(key, previous === undefined || previous?.excerpt === part.excerpt ? part : null);
    }
  }
  return index;
}

export function lookupTaskQuoteSource(index: TaskQuoteSourceIndex, source: QuoteSource): MessageReferencePart | undefined {
  if (!source.messageReference || typeof source.snippet !== "string") return;
  const key = quoteKey(source.runId, source.messageReference);
  const part = key ? index.get(key) : undefined;
  return part && part.excerpt === source.snippet ? part : undefined;
}
