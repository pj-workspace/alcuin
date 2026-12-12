import type { AnswerUpdateMessagePart, ExecutionEvent } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { receiptSource } from "../citations/citation-model.ts";
import { answerEntries, loadedAnswerSource, type AnswerEntry, type AnswerHistory } from "./answer-history.ts";
import { questionRecords } from "./question-model.ts";

export function latestAnswerUpdate(turns: readonly ConversationTurn[], target: AnswerUpdateMessagePart) {
  const origin = turns.findIndex(turn => turn.runId === target.run_id);
  if (origin < 0) return;
  return turns.findLast((turn, index) => index > origin && turn.runId && turn.confirmedInput && !turn.taskStep &&
    turn.answerUpdate?.run_id === target.run_id && turn.answerUpdate.input_id === target.input_id &&
    turn.answerUpdate.event_id === target.event_id && turn.answerUpdate.question === target.question);
}

type UpdatePointer = { run_id: string; source_run_id: string; input_id: string };

export function answerUpdatePointers(event: ExecutionEvent): UpdatePointer[] {
  const values: unknown = event.payload.answer_updates;
  if (event.type !== "context.assembled" || !Array.isArray(values) || values.length > 8) return [];
  const seen = new Set<string>();
  return values.filter((ref): ref is UpdatePointer => {
    if (!ref || typeof ref !== "object" || Object.keys(ref).length !== 3 ||
        ![ref.run_id, ref.source_run_id, ref.input_id].every(id => typeof id === "string" && id.trim()) ||
        ref.source_run_id === ref.run_id || ref.source_run_id === event.run_id || seen.has(ref.input_id)) return false;
    seen.add(ref.input_id);
    return true;
  });
}

// Tie a historical reply to the answer it actually received, even after further edits.
export function answerInContext(turns: readonly ConversationTurn[], threadId: string, replyId: string, ref: UpdatePointer) {
  const index = turns.findIndex(turn => turn.runId === replyId);
  const source = turns.find(turn => turn.runId === ref.source_run_id);
  if (index < 0 || !source || source.taskStep || source.status !== "completed") return;
  const record = questionRecords(source.events, source.status).find(record => record.id === ref.input_id);
  if (!record || record.taskId) return;
  const receipt = receiptSource(record, source.events, threadId, source.runId);
  if (!receipt) return;
  const turn = latestAnswerUpdate(turns.slice(0, index + 1), {
    type: "answer_update", run_id: ref.source_run_id, event_id: receipt.eventId,
    question: record.question, input_id: ref.input_id,
  });
  if (turn?.runId === ref.run_id) return { question: record.question, text: turn.confirmedInput };
}

/** Compare an explicit context pointer with the latest accepted change, never a timestamp or a draft. */
export function answerChangeForReply(
  turns: readonly ConversationTurn[], threadId: string, replyId: string, ref: UpdatePointer, history: AnswerHistory,
): { target: AnswerUpdateMessagePart; then: AnswerEntry; latest: AnswerEntry } | undefined {
  const answer = answerInContext(turns, threadId, replyId, ref);
  if (!answer?.text) return;
  const target = turns.find(turn => turn.runId === ref.run_id)?.answerUpdate;
  if (!target || target.run_id !== ref.source_run_id || target.input_id !== ref.input_id || target.question !== answer.question) return;
  const entries = answerEntries(history, threadId, target);
  const then = entries.find(entry => entry.runId === ref.run_id);
  const latest = entries.at(-1);
  if (!then || then.text !== answer.text || !latest?.source || latest.text === then.text) return;
  // A stale history or a missing receipt must not promote an older change to "latest".
  const current = latestAnswerUpdate(turns, target);
  if (!current || current.runId !== latest.runId || current.confirmedInput !== latest.text ||
      loadedAnswerSource(threadId, target, latest, current.events)?.eventId !== latest.source.eventId) return;
  return { target, then, latest };
}
