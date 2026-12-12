import type { MessageReferencePart } from "@alcuin/contracts";
import type { CitationSource } from "./citations/citation-model.ts";
import { canCorrectReply } from "./reply-correction-preview.ts";
import type { ConversationTurn } from "./thread-session-reducer.ts";

export type ReplyCorrectionRecord = {
  original: ConversationTurn;
  revised: ConversationTurn;
  reference: MessageReferencePart;
  depth: number;
};

// Match the persisted question, not just a run mentioned by the model.
// Other chats can contribute a quote, but never supply the receiving turn.
export function sentCitationQuote(turn: ConversationTurn,
  source: Pick<CitationSource, "runId" | "messageReference" | "messageCreatedAt" | "snippet">) {
  const ref = source.messageReference;
  if (!ref || ref.role !== "assistant" || !turn.runId || source.runId !== turn.runId || ref.run_id === turn.runId ||
    turn.optimistic || turn.status !== "completed" || !turn.hasSavedMessageReferences || turn.replyCorrectionRunId ||
    !source.snippet?.trim() || !source.messageCreatedAt || !Number.isFinite(Date.parse(source.messageCreatedAt)) ||
    !Number.isSafeInteger(ref.start) || !Number.isSafeInteger(ref.end) || ref.start < 0 || ref.end - ref.start > 1200 ||
    Array.from(source.snippet).length !== ref.end - ref.start) return;
  const matches = turn.messageReferences?.filter(part => part.type === "message_reference" && part.role === ref.role &&
    part.thread_id === ref.thread_id && part.run_id === ref.run_id && part.start === ref.start && part.end === ref.end);
  if (matches?.length === 1 && matches[0].excerpt === source.snippet && matches[0].created_at === source.messageCreatedAt) {
    return matches[0];
  }
}

// An inline replacement is meaningful only if the entire rest of the answer
// was preserved. Leave structural Markdown and multi-edit replies to comparison.
export function exactReplacement({ original, revised, reference }: ReplyCorrectionRecord) {
  const before = original.assistantText;
  const after = revised.assistantText;
  const { start, excerpt } = reference;
  if (before === after || excerpt.length > 80 || excerpt.includes("[[cite:")) return;
  const offset = Array.from(before).slice(0, start).join("").length;
  const size = after.length - before.length + excerpt.length;
  if (size <= 0 || size > 80 || !after.startsWith(before.slice(0, offset)) ||
      !after.endsWith(before.slice(offset + excerpt.length))) return;
  const replacement = after.slice(offset, offset + size);
  if (replacement.trim() && !/[\r\n`*<>[\]]/u.test(excerpt + replacement)) return replacement;
}

// Preselect only when the saved draft includes the entire change. A partial
// overlap cannot tell us which words in the new reply the reader wants.
export function suggestedQuote(record: ReplyCorrectionRecord, quote: MessageReferencePart) {
  const { reference } = record;
  if (quote.thread_id !== reference.thread_id || quote.run_id !== reference.run_id || quote.role !== "assistant"
    || quote.start > reference.start || quote.end < reference.end) return;
  const replacement = exactReplacement(record);
  if (!replacement) return;
  const end = quote.end - (reference.end - reference.start) + Array.from(replacement).length;
  if (end - quote.start <= 1200) return { start: quote.start, end };
}

// The reducer replaces the active turn on each streamed delta. Neither its
// text nor its events are part of history until the reply has been saved.
export function createHistorySelector() {
  let previous: { threadId: string; turns: readonly ConversationTurn[]; history: ReturnType<typeof buildReplyCorrectionHistory> } | null = null;
  return (threadId: string | null, turns: readonly ConversationTurn[]) => {
    if (!threadId || !turns.some(turn => turn.replyCorrectionRunId)) {
      previous = null;
      return null;
    }
    const prior = previous;
    if (prior?.threadId === threadId && prior.turns.length === turns.length && turns.every((turn, index) => {
      const old = prior.turns[index];
      return old === turn || (turn.status !== "completed" && old.status !== "completed" && turn.runId === old.runId);
    })) return prior.history;
    const history = buildReplyCorrectionHistory(threadId, turns);
    previous = { threadId, turns, history };
    return history;
  };
}

function correctionReference(turn: ConversationTurn) {
  // A correction accepts just one saved selection and a plain-text instruction.
  if (turn.hasSavedMessageReferences !== true || turn.messageReferences?.length !== 1
    || turn.questionRevision || turn.answerUpdate || turn.followupToRunId || turn.followupDelivery
    || turn.webQuery || turn.attachments.length || turn.artifactReferences?.length
    || turn.passageReference || turn.citationReferences?.length || !turn.input.trim()
    || (turn.confirmedInput !== undefined && turn.confirmedInput !== turn.input)) return;
  return turn.messageReferences[0];
}

export function buildReplyCorrectionHistory(threadId: string | null | undefined, turns: readonly ConversationTurn[]) {
  const sources = new Map<string, ConversationTurn>();
  const children = new Map<string, ReplyCorrectionRecord[]>();
  const order = new Map<ConversationTurn, number>();
  const counts = new Map<string, number>();
  const texts = new Map<ConversationTurn, string[]>();

  function matches(original: ConversationTurn, part: MessageReferencePart) {
    const { start, end, excerpt } = part;
    if (part.type !== "message_reference" || part.role !== "assistant"
      || part.thread_id !== threadId || part.run_id !== original.runId
      || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end
      || end - start > 1200 || typeof excerpt !== "string" || !excerpt.trim()) return false;
    // Server offsets count Unicode code points, including repeated occurrences.
    let text = texts.get(original);
    if (!text) {
      text = Array.from(original.assistantText);
      texts.set(original, text);
    }
    return end <= text.length && text.slice(start, end).join("") === excerpt;
  }

  if (threadId?.trim() && turns.some(turn => turn.replyCorrectionRunId)) {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const { runId } of turns) {
      if (!runId) continue;
      if (seen.has(runId)) duplicates.add(runId);
      seen.add(runId);
    }
    // The reducer supplies timeline order, including the live, locally dated turn.
    // Only earlier verified nodes can be parents, excluding forward links and cycles.
    for (const [index, revised] of turns.entries()) {
      const { runId, replyCorrectionRunId: parent } = revised;
      if (!runId?.trim() || duplicates.has(runId) || !canCorrectReply(revised)) continue;
      if (parent !== undefined) {
        const original = sources.get(parent);
        const reference = correctionReference(revised);
        if (!original || !reference || !matches(original, reference)) continue;
        const records = children.get(parent) ?? [];
        records.push({ original, revised, reference, depth: 1 });
        children.set(parent, records);
        order.set(revised, index);
      }
      sources.set(runId, revised);
    }
    // Each reply has one parent at most. Count descendants once so rendering
    // the badges in a long chain never has to flatten every subtree.
    for (let i = turns.length - 1; i >= 0; --i) {
      const turn = turns[i];
      const parent = turn.replyCorrectionRunId;
      if (parent && order.has(turn)) {
        counts.set(parent, (counts.get(parent) ?? 0) + 1 + (counts.get(turn.runId!) ?? 0));
      }
    }
  }

  function forReply(runId: string): readonly ReplyCorrectionRecord[] {
    const direct = children.get(runId);
    if (!direct) return [];
    // Expand only this subtree, without recursion or copying each path at build time.
    const result = direct.slice();
    for (const { revised, depth } of result) {
      const next = children.get(revised.runId!);
      if (next) for (const child of next) result.push({ ...child, depth: depth + 1 });
    }
    if (result.length > direct.length) result.sort((a, b) => order.get(a.revised)! - order.get(b.revised)!);
    return result;
  }

  function forPassage(part: MessageReferencePart): readonly ReplyCorrectionRecord[] {
    const direct = children.get(part.run_id);
    if (!direct || !matches(direct[0].original, part)) return [];
    // Descendant offsets describe a different reply and cannot be projected back.
    return direct.filter(({ reference }) => reference.start < part.end && part.start < reference.end);
  }

  function links(originalId: string, revisedId: string) {
    let current = sources.get(revisedId);
    while (current?.replyCorrectionRunId) {
      if (current.replyCorrectionRunId === originalId) return true;
      current = sources.get(current.replyCorrectionRunId);
    }
    return false;
  }

  return { forReply, forPassage, links, count: (runId: string) => counts.get(runId) ?? 0 };
}
