import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { activityRequest, snapshotEvents } from "./activity-snapshot.ts";
import { activityExchanges, activityHighlights, activityRows } from "./activity-model.ts";

const timestamp = "2026-09-22T00:00:00Z";
function event(sequence: number, type: string, payload: ExecutionEvent["payload"] = {}): ExecutionEvent {
  return { sequence, type, payload, id: `event-${sequence}`, run_id: "run", timestamp };
}
function turn(events: ExecutionEvent[], status: ConversationTurn["status"] = "completed"): ConversationTurn {
  return { id: "turn", runId: "run", input: "", assistantText: "", attachments: [], status, events, createdAt: timestamp, optimistic: false };
}

const question = event(1, "input.required", { input_id: "id", question: "Audience?", call_id: "ask" });
const answer = event(2, "input.answered", { input_id: "id", answer: "Team" });
const action = { approval_id: "id", tool: "update", call_id: "call" };
const approval = event(3, "approval.required", { ...action, can_correct: true, arguments: { private: true },
  display_arguments: { name: "Before" }, arguments_partial: false });
const denial = event(4, "approval.decided", { ...action, decision: "denied", correction: "Rename" });

test("only adjacent consecutive deltas of one type collapse, preserving terminal and extension events", () => {
  const events = [
    event(1, "reasoning.delta"), event(2, "reasoning.delta"), event(3, "message.delta"), event(4, "message.delta"),
    event(5, "tool.completed"), event(6, "message.delta"), event(8, "message.delta"),
    event(9, "extension.event"), event(10, "run.completed"),
  ];
  const rows = activityRows(turn(events));
  assert.deepEqual(rows.map(row => [row.first.sequence, row.last.sequence]), [[1, 2], [3, 4], [5, 5], [6, 6], [8, 8], [9, 9], [10, 10]]);
  assert.equal(rows.at(-1)?.first.type, "run.completed");
});

test("live requests and completed responses share run-scoped records even when both interaction types reuse an ID", () => {
  assert.equal(activityRows(turn([question], "waiting_for_input"))[0].question?.state, "pending");
  assert.equal(activityRows(turn([approval], "waiting_for_approval"))[0].approval?.state, "pending");
  const foreign = [question, answer, approval, denial].map(e => ({ ...e, run_id: "other" }));
  const rows = activityRows(turn([question, ...foreign, answer, approval, denial]));
  assert.equal(rows.length, 4);
  assert.equal(rows[0].question?.answer, "Team");
  assert.equal(rows[1].question, rows[0].question);
  assert.equal(rows[2].approval?.state, "denied");
  assert.equal(rows[3].approval, rows[2].approval);
  assert.equal(activityRows(turn([question, ...foreign]))[0].question?.state, "closed");
  assert.deepEqual(activityRows({ ...turn([question]), runId: null }), []);
  const skipped = event(2, "input.answered", { input_id: "id", skip: true });
  assert.equal(activityRows(turn([question, skipped]))[1].question?.state, "skipped");
});

test("adjustments retain the approved display projection and separate execution receipt", () => {
  const next = { ...action, approval_id: "next", call_id: "next-call" };
  const rows = activityRows(turn([approval, denial,
    event(5, "approval.required", { ...next, corrected_from_approval_id: "id", display_arguments: { name: "After" } }),
    event(6, "approval.decided", { ...next, decision: "approved" }),
    event(7, "tool.completed", { ...next, status: "succeeded" })]));
  assert.deepEqual(rows[0].approval?.arguments, { name: "Before" });
  assert.equal(rows[1].approval?.correction, "Rename");
  assert.equal(rows[2].approval?.revision?.approvalId, "id");
  assert.equal(rows[3].approval?.state, "succeeded");
  assert.equal(rows[4].approval, undefined);
});

test("missing, conflicting and ambiguous interactions retain rows without a misleading association", () => {
  for (const events of [
    [answer, denial], [question, question, answer], [question, { ...answer, sequence: 1 }], [approval, denial, event(5, denial.type, denial.payload)],
    [question, event(0, answer.type, answer.payload)], [approval, event(4, denial.type, { ...denial.payload, tool: "other" })],
    [question, event(2, answer.type, { ...answer.payload, call_id: "other" })],
    [question, event(2, answer.type, { input_id: "id", answer: {} })],
    [approval, event(4, denial.type, { ...action, decision: "unknown" })],
  ]) {
    const rows = activityRows(turn(events));
    assert.equal(rows.length, events.length);
    assert.ok(rows.every(row => !row.approval && !row.question));
  }
});

test("timeline sources use Studio normalization, including deduplication and safe links", () => {
  const web = event(1, "citation.created", { citation_id: "s1", locator: "https://example.org/page" });
  const rows = activityRows(turn([{ ...web, run_id: "other" }, web,
    event(2, web.type, { citation_id: "s2", locator: "https://example.org/page#section" }),
    event(3, web.type, { citation_id: "s3", locator: "javascript:void(0)" })]));
  assert.equal(rows[0].citation?.publisher, "example.org");
  assert.equal(rows[1].citation, undefined);
  assert.equal(rows[2].citation?.url, null);
  assert.equal(rows[2].citation?.number, 2);
});

test("only incomplete terminal histories need an on-demand snapshot", () => {
  const start = event(1, "run.started");
  for (const status of ["queued", "running", "waiting_for_input", "waiting_for_approval", "cancel_requested", "submitting"] as const) {
    assert.equal(activityRequest(turn([start], status), "ws", "thread"), null);
  }
  for (const status of ["completed", "cancelled", "failed"] as const) {
    const end = event(2, `run.${status}`);
    assert.equal(activityRequest(turn([start, end], status), "ws", "thread"), null);
    for (const partial of [[], [start], [end], [start, { ...end, sequence: 3 }]]) {
      assert.ok(activityRequest(turn(partial, status), "ws", "thread"));
    }
  }
});

test("snapshot must agree with the selection and existing event identities, in complete sequence order", () => {
  const start = event(1, "run.started");
  const source = event(2, "citation.created");
  const end = event(3, "run.completed");
  const request = activityRequest(turn([source]), "ws", "thread");
  assert.ok(request);
  const snapshot = { id: "run", workspace_id: "ws", thread_id: "thread", status: "completed" as const, events: [start, source, end] };
  assert.equal(snapshotEvents(request, snapshot), snapshot.events);
  for (const wrong of [{ id: "other" }, { thread_id: "other" }, { workspace_id: "other" }, { status: "failed" as const }]) {
    assert.equal(snapshotEvents(request, { ...snapshot, ...wrong }), null);
  }
  for (const events of [[start, end], [start, end, source], [source, end], [start, source],
    [start, source, event(3, "run.cancelled")], [start, source, event(3, "run.failed"), event(4, "run.completed")],
    ...[{ run_id: "other" }, { id: start.id }, { id: "other" }, { type: "run.started" }, { type: "tool.completed" },
      { timestamp: "invalid" }, { payload: [] }].map(change => [start, { ...source, ...change }, end])]) {
    assert.equal(snapshotEvents(request, { ...snapshot, events }), null);
  }
  assert.deepEqual(request.events, [source]);
});

test("summarize matching outcomes but never fold a failure, correction or another tool into the action", () => {
  const accepted = event(4, "approval.decided", { ...action, decision: "approved" });
  const done = event(5, "tool.completed", { ...action, status: "succeeded" });
  const failed = event(5, "tool.completed", { ...action, status: "failed" });
  const overview = (...events: ExecutionEvent[]) =>
    activityHighlights(activityRows(turn(events))).map(row => row.first.sequence);
  assert.deepEqual(overview(approval, accepted, done), [3]);
  assert.deepEqual(overview(approval, accepted, failed), [3, 5]);
  assert.deepEqual(overview(approval, denial, event(5, "tool.completed", { ...action, status: "denied" })), [3, 4]);
  assert.deepEqual(overview(approval, accepted, event(5, "tool.completed", { ...action, tool: "other", status: "succeeded" })), [3, 5]);
  assert.deepEqual(overview(approval, done), [3, 5]);
  assert.equal(activityRows(turn([approval, done]))[0].approval, undefined);
});

test("searchable exchanges exclude private notes, tool arguments, skipped answers and unrelated runs", () => {
  const changes = { ...denial, payload: { ...denial.payload, note: "personal" } };
  assert.deepEqual(activityExchanges(turn([question, answer, approval, changes])), ["Audience?", "Team", "Rename"]);
  const skip = { ...answer, payload: { ...answer.payload, skip: true } };
  assert.deepEqual(activityExchanges(turn([question, skip])), ["Audience?"]);
  assert.deepEqual(activityExchanges(turn([question, { ...answer, run_id: "other" }])), ["Audience?"]);
  assert.deepEqual(activityExchanges(turn([approval, changes, changes])), []);
});
