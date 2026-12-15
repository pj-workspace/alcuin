import type { ExecutionEvent } from "@alcuin/contracts";
import { approvalRecords, type ApprovalRecord } from "../approvals/approval-model.ts";
import { collectCitationSources, type CitationSource } from "../citations/citation-model.ts";
import { questionRecords, type QuestionRecord } from "../questions/question-model.ts";
import type { ConversationTurn } from "../thread-session-reducer.ts";

export type ActivityRow = {
  first: ExecutionEvent;
  last: ExecutionEvent;
  question?: QuestionRecord;
  approval?: ApprovalRecord;
  citation?: CitationSource;
};

function identified(value: unknown): value is string {
  return typeof value === "string" && !!value.trim();
}

// Record models can tolerate replayed events. To annotate individual timeline
// entries, require a unique request and at most one compatible response.
function interactionPairs(events: ExecutionEvent[], requestType: string, responseType: string, key: string) {
  const pairs = new Map<string, { request?: ExecutionEvent; response?: ExecutionEvent } | null>();
  for (const event of events) {
    if (event.type !== requestType && event.type !== responseType) continue;
    const id = event.payload[key];
    if (!identified(id)) continue;
    const slot = event.type === requestType ? "request" : "response";
    const pair = pairs.get(id);
    pairs.set(id, pair === null || pair?.[slot] ? null : { ...pair, [slot]: event });
  }
  return (id: string) => {
    const pair = pairs.get(id);
    if (!pair?.request) return;
    const { request, response } = pair;
    if (response && (response.sequence <= request.sequence ||
      ["call_id", "task_id", "step_id", "attempt_id", "tool", "question"].some(field =>
        response.payload[field] != null && response.payload[field] !== request.payload[field]))) return;
    return { request, response };
  };
}

export function activityRows(turn: ConversationTurn): ActivityRow[] {
  if (!identified(turn.runId)) return [];
  const events = turn.events.filter(event => event.run_id === turn.runId);
  const rows: ActivityRow[] = [];
  for (const event of events) {
    const previous = rows.at(-1);
    if (previous && previous.last.type === event.type && previous.last.sequence + 1 === event.sequence
      && (event.type === "message.delta" || event.type === "reasoning.delta")) {
      previous.last = event;
    } else {
      rows.push({ first: event, last: event });
    }
  }

  // Avoid building indexes over every streamed token.
  const details = events.filter(event => ["input.required", "input.answered", "approval.required",
    "approval.decided", "tool.completed", "citation.created"].includes(event.type));
  const questions = new Map(questionRecords(details, turn.status).map(record => [record.id, record]));
  const approvals = new Map(approvalRecords(details, turn.status).map(record => [record.id, record]));
  const questionPair = interactionPairs(details, "input.required", "input.answered", "input_id");
  const approvalPair = interactionPairs(details, "approval.required", "approval.decided", "approval_id");
  const sources = collectCitationSources(details);
  const byEvent = new Map(sources.map(source => [source.eventId, source]));
  const ids = new Map<string, number>();
  const sequences = new Map<number, number>();
  for (const { id, sequence } of details) {
    ids.set(id, (ids.get(id) ?? 0) + 1);
    sequences.set(sequence, (sequences.get(sequence) ?? 0) + 1);
  }
  const valid = ({ id, sequence }: ExecutionEvent) => identified(id) && ids.get(id) === 1
    && Number.isSafeInteger(sequence) && sequences.get(sequence) === 1;
  for (const row of rows) {
    const { first } = row;
    if (!valid(first)) continue;
    if (first.type === "input.required" || first.type === "input.answered") {
      const record = questions.get(first.payload.input_id);
      const pair = record && questionPair(record.id);
      if (!record || !identified(record.question) || !pair || !valid(pair.request)) continue;
      const answer = pair.response;
      if (answer && (!valid(answer) || (answer.payload.skip != null && typeof answer.payload.skip !== "boolean")
        || (!answer.payload.skip && !identified(answer.payload.answer)))) continue;
      row.question = record;
    } else if (first.type === "approval.required" || first.type === "approval.decided") {
      const record = approvals.get(first.payload.approval_id);
      const pair = record && approvalPair(record.id);
      if (!record || !identified(record.tool) || !pair || !valid(pair.request)) continue;
      if (pair.response && (!valid(pair.response) || !record.decision)) continue;
      if (!pair.response && (record.state === "succeeded" || record.state === "failed")) continue;
      row.approval = record;
    } else if (first.type === "citation.created") {
      const source = byEvent.get(first.id);
      if (source) row.citation = source;
    }
  }
  return rows;
}

// A confirmed action can show the decision and its receipt together. Keep
// unmatched results, corrections and failures independently inspectable.
export function activityHighlights(rows: ActivityRow[]) {
  const actions = new Map<string, ActivityRow>();
  for (const row of rows) {
    if (row.first.type === "approval.required" && row.approval) actions.set(row.approval.id, row);
  }
  const interactive = actions.size > 0 || rows.some(row => row.question);
  return rows.filter(({ first: { type, payload, timestamp }, approval }) => {
    if (type === "context.assembled" || type === "tool.requested") return false;
    if (interactive && (type === "reasoning.delta" || type === "message.delta")) return false;
    if (type === "approval.decided" && approval?.decision && !approval.correction) return false;
    if (type !== "tool.completed") return true;
    if (payload.tool === "human.ask" && payload.status === "succeeded" && interactive) return false;
    const request = actions.get(payload.approval_id);
    const record = request?.approval;
    if (!record?.decision || record.tool !== payload.tool || !identified(payload.call_id)
      || request?.first.payload.call_id !== payload.call_id || record.state !== payload.status) return true;
    return record.state !== "denied" && (record.state !== "succeeded" || record.completedAt !== timestamp);
  });
}

/** Search the exchanges the user can read, never private notes, hidden arguments or reasoning. */
export function activityExchanges(turn: ConversationTurn) {
  const interactions = turn.events.filter(event => event.type === "input.required" || event.type === "input.answered"
    || event.type === "approval.required" || event.type === "approval.decided" || event.type === "tool.completed");
  if (!interactions.length) return [];
  const lines: string[] = [];
  for (const { first, question, approval } of activityRows({ ...turn, events: interactions })) {
    if (first.type === "input.required" && question) lines.push(question.question);
    if (first.type === "input.answered" && question?.state === "answered" && question.answer) lines.push(question.answer);
    if (first.type === "approval.decided" && approval?.correction) lines.push(approval.correction);
  }
  return lines;
}
