import type { CitationReferenceMessagePart } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { ownAnswerSource, receiptSource, savedAnswer, type AnswerReference, type CitationSource } from "../citations/citation-model.ts";
import { questionRecords } from "./question-model.ts";

type Update = { runId: string; originalEventId: string; source?: CitationSource };
export type AnswerHistory = ReadonlyMap<string, Update>;
export const noAnswerUpdates: AnswerHistory = new Map();
const key = (thread: string, run: string, input: string, question: string) => JSON.stringify([thread, run, input, question]);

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
    const previous = history.get(id);
    if (!previous) {
      const record = questionRecords(origin.events, origin.status).find(record => record.id === target.input_id);
      if (!record || record.taskId || record.question !== target.question ||
          receiptSource(record, origin.events, threadId, target.run_id)?.eventId !== target.event_id) continue;
    } else if (previous.originalEventId !== target.event_id) continue;
    const source = ownAnswerSource(turn.events, threadId, runId, target.input_id, confirmedInput);
    const answer = source?.answerReference;
    const verified = answer?.original?.event_id === target.event_id && answer.original.run_id === target.run_id &&
      answer.question === target.question;
    history.set(id, { runId, originalEventId: target.event_id, source: verified ? source : undefined });
  }
  return history.size ? history : noAnswerUpdates;
}

export function answerPosition(answer: AnswerReference, history: AnswerHistory) {
  const update = history.get(key(answer.threadId, answer.original?.run_id ?? answer.runId, answer.inputId, answer.question));
  if (!update || (answer.original && update.originalEventId !== answer.original.event_id)) {
    return { role: answer.original ? "updated" : "saved" } as const;
  }
  if (answer.runId === update.runId) return { role: "latest" } as const;
  return { role: answer.original ? "earlier" : "original", latest: update.source } as const;
}

export function answerTitle(answer: AnswerReference, history: AnswerHistory, zh: boolean, fallback?: string) {
  switch (answerPosition(answer, history).role) {
    case "original": return zh ? "原回答" : "Original answer";
    case "earlier": return zh ? "较早的更正" : "Earlier update";
    case "latest": return zh ? "最新回答" : "Latest answer";
    case "updated": return zh ? "更正后的回答" : "Updated answer";
    default: return fallback ?? (zh ? "你的回答" : "Your answer");
  }
}

/** Re-read the exact event before switching. A failed preview must never discard the draft's original. */
export function matchesUpdate(snapshot: CitationReferenceMessagePart, latest: CitationSource) {
  const expected = latest.answerReference;
  if (!expected?.original || snapshot.run_id !== latest.runId || snapshot.event_id !== latest.eventId ||
      snapshot.locator !== latest.locator || snapshot.snippet !== latest.snippet) return false;
  const actual = savedAnswer(snapshot, expected.threadId);
  return actual?.original?.run_id === expected.original.run_id && actual.original.event_id === expected.original.event_id &&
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
        inputs.push(turn.runId, turn.answerUpdate, turn.confirmedInput, turn.status, turn.taskStep);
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
