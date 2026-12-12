import type { AnswerUpdateMessagePart, CitationReferenceMessagePart, ExecutionEvent } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { ownAnswerSource, receiptSource, savedAnswer, type AnswerReference, type CitationSource } from "../citations/citation-model.ts";
import { questionRecords } from "./question-model.ts";

export type AnswerEntry = { runId: string; text: string; at?: string; source?: CitationSource };
type Update = { originalEventId: string; entries: AnswerEntry[]; numbers: Map<string, number> };
export type AnswerHistory = ReadonlyMap<string, Update>;
export const noAnswerUpdates: AnswerHistory = new Map();
const key = (thread: string, run: string, input: string, question: string) => JSON.stringify([thread, run, input, question]);

export function answerEntries(history: AnswerHistory, threadId: string, target: AnswerUpdateMessagePart): readonly AnswerEntry[] {
  const update = history.get(key(threadId, target.run_id, target.input_id, target.question));
  return update && update.originalEventId === target.event_id ? update.entries : [];
}

/** The displayed time may come from an optimistic turn. Bind the receipt to its own text and original pointer. */
export function loadedAnswerSource(threadId: string, target: AnswerUpdateMessagePart, entry: AnswerEntry, events: ExecutionEvent[]): CitationSource | undefined {
  if (entry.runId === target.run_id || !entry.text.trim()) return;
  const source = ownAnswerSource(events, threadId, entry.runId, target.input_id, entry.text);
  const answer = source?.answerReference;
  if (answer?.original?.event_id === target.event_id && answer.original.run_id === target.run_id &&
      answer.question === target.question) return source;
}

/** An accepted change supersedes an earlier one even if it has no quotable event yet. */
export function buildAnswerHistory(threadId: string | null, turns: readonly ConversationTurn[]): AnswerHistory {
  if (!threadId || !turns.some(turn => turn.answerUpdate && turn.confirmedInput)) return noAnswerUpdates;
  const origins = new Map<string, ConversationTurn>();
  const history = new Map<string, Update>();
  for (const turn of turns) {
    const { runId, confirmedInput, answerUpdate: target } = turn;
    if (!runId || turn.taskStep) continue;
    if (!target) {
      if (turn.status === "completed") origins.set(runId, turn);
      continue;
    }
    const origin = origins.get(target.run_id);
    if (!origin || !confirmedInput?.trim() || runId === target.run_id) continue;
    const id = key(threadId, target.run_id, target.input_id, target.question);
    let update = history.get(id);
    if (!update) {
      const events = origin.events.filter(event => event.run_id === target.run_id);
      const record = questionRecords(events, origin.status).find(record => record.id === target.input_id);
      if (!record?.answer || record.taskId || record.question !== target.question) continue;
      const source = receiptSource(record, events, threadId, target.run_id);
      if (!source || source.eventId !== target.event_id) continue;
      const original = { runId: target.run_id, text: record.answer, at: record.answeredAt, source };
      update = { originalEventId: source.eventId, entries: [original], numbers: new Map() };
      history.set(id, update);
    }
    if (update.originalEventId !== target.event_id || update.numbers.has(runId)) continue;
    const entry = { runId, text: confirmedInput };
    const source = loadedAnswerSource(threadId, target, entry, turn.events);
    update.numbers.set(runId, update.entries.length);
    update.entries.push({ ...entry, at: source?.answerReference?.answeredAt ?? turn.createdAt, source });
  }
  return history.size ? history : noAnswerUpdates;
}

export function answerPosition(answer: AnswerReference, history: AnswerHistory) {
  const update = history.get(key(answer.threadId, answer.original?.run_id ?? answer.runId, answer.inputId, answer.question));
  if (!update || (answer.original && update.originalEventId !== answer.original.event_id)) {
    return { role: answer.original ? "updated" : "saved" } as const;
  }
  const latest = update.entries[update.entries.length - 1];
  if (answer.runId === latest.runId) return { role: "latest" } as const;
  if (answer.original) return { role: "earlier", latest: latest.source, number: update.numbers.get(answer.runId) } as const;
  return { role: "original", latest: latest.source } as const;
}

export function answerTitle(answer: AnswerReference, history: AnswerHistory, zh: boolean, fallback?: string) {
  const position = answerPosition(answer, history);
  switch (position.role) {
    case "original": return zh ? "原回答" : "Original answer";
    case "earlier": {
      const label = zh ? "较早的更正" : "Earlier update";
      return position.number ? `${label} · ${position.number}` : label;
    }
    case "latest": return zh ? "最新回答" : "Latest answer";
    case "updated": return zh ? "更正后的回答" : "Updated answer";
    default: return fallback ?? (zh ? "你的回答" : "Your answer");
  }
}

/** Re-read the exact event before switching. A failed preview must never discard the draft's original. */
export function matchesUpdate(snapshot: CitationReferenceMessagePart, latest: CitationSource) {
  return Boolean(latest.answerReference?.original) && matchesAnswerSnapshot(snapshot, latest);
}

export function matchesAnswerSnapshot(snapshot: CitationReferenceMessagePart, source: CitationSource): boolean {
  const expected = source.answerReference;
  if (!expected || snapshot.run_id !== source.runId || snapshot.event_id !== source.eventId ||
      snapshot.locator !== source.locator || snapshot.snippet !== source.snippet) return false;
  const actual = savedAnswer(snapshot, expected.threadId);
  return actual?.runId === expected.runId && actual.inputId === expected.inputId &&
    actual.original?.run_id === expected.original?.run_id && actual.original?.event_id === expected.original?.event_id &&
    actual.question === expected.question && actual.answeredAt === expected.answeredAt && actual.truncated === expected.truncated;
}

/** Streaming text should not invalidate all the citation labels in a long chat. */
export function createAnswerHistorySelector() {
  let previous: unknown[] = [];
  let history: AnswerHistory = noAnswerUpdates;
  return (threadId: string | null, turns: readonly ConversationTurn[]) => {
    const originals = new Set(turns.flatMap(turn => turn.answerUpdate ? [turn.answerUpdate.run_id] : []));
    const inputs: unknown[] = [threadId];
    if (threadId && originals.size) {
      for (const turn of turns) {
        if (!turn.answerUpdate && (!turn.runId || !originals.has(turn.runId))) continue;
        inputs.push(turn.runId, turn.answerUpdate, turn.confirmedInput, turn.createdAt, turn.status, turn.taskStep);
        for (const event of turn.events) {
          if (event.type === "input.required" || event.type === "input.answered" || event.type === "citation.created") inputs.push(event);
        }
      }
    }
    if (inputs.length !== previous.length || inputs.some((item, index) => item !== previous[index])) {
      previous = inputs;
      history = buildAnswerHistory(threadId, turns);
    }
    return history;
  };
}
