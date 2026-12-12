import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";
import { earlierReplyOptions } from "./earlier-reply-options.ts";
import { questionRecords } from "./question-model.ts";

const required: ExecutionEvent = { id: "ev1", run_id: "run1", sequence: 2, timestamp: "2026-09-22T00:00:00Z", type: "input.required", payload: { input_id: "inp1", question: "Audience?", options: ["Engineering", "Management"] } };
const answered: ExecutionEvent = { ...required, id: "ev2", sequence: 3, type: "input.answered", payload: { input_id: "inp1", answer: "Engineering", skip: false } };
test("only a waiting Run offers an answer; replayed frames do not duplicate questions", () => {
  assert.equal(questionRecords([required, required], "waiting_for_input").length, 1);
  assert.equal(questionRecords([required], "waiting_for_input")[0].state, "pending");
  for (const status of ["failed", "completed", "cancelled", "cancel_requested", "running"] as const) assert.equal(questionRecords([required], status)[0].state, "closed");
});
test("ordered records preserve answers and explicit skipping on refresh", () => {
  assert.equal(questionRecords([answered, required], "completed")[0].answer, "Engineering");
  assert.equal(questionRecords([required, { ...answered, payload: { ...answered.payload, skip: true, answer: "" } }], "running")[0].state, "skipped");
  assert.deepEqual(questionRecords([answered], "completed"), []);
});

test("only an answered chat question with the server flag loads the saved reply passage", () => {
  const saved = { ...answered, payload: { ...answered.payload, has_reply_reference: true } };
  assert.equal(questionRecords([saved, required], "completed")[0].hasReplyReference, true);
  for (const payload of [{ skip: true }, { has_reply_reference: "true" }, { has_reply_reference: undefined }]) {
    assert.equal(questionRecords([required, { ...saved, payload: { ...saved.payload, ...payload } }], "running")[0].hasReplyReference, false);
  }
  const task = { ...required, payload: { ...required.payload, task_id: "task" } };
  assert.equal(questionRecords([task, saved], "completed")[0].hasReplyReference, false);
});

test("answer options include only previously saved regular replies in reverse order", () => {
  const turn = (id: string, overrides: Partial<ConversationTurn> = {}): ConversationTurn => ({
    id, runId: id, input: "Question", assistantText: "Answer", events: [], attachments: [],
    createdAt: "", status: "completed", optimistic: false, hasSavedReply: true, ...overrides,
  });
  const taskStep = { task_id: "t", step_id: "s", ordinal: 1, title: "Step" };
  const turns = [
    turn("first"),
    turn("task", { taskStep }),
    turn("internal", { inputOrigin: "task_instruction" }),
    turn("embedded", { inputOrigin: "embed" }),
    turn("tool", { inputOrigin: "requested_tool" }),
    turn("direct", { events: [{ id: "e", run_id: "direct", sequence: 1, type: "run.started", timestamp: "",
      payload: { invocation: "requested_tool" } }] }),
    turn("cancelled", { status: "cancelled" }),
    turn("failed", { status: "failed" }),
    turn("optimistic", { optimistic: true }),
    turn("empty", { assistantText: "  " }),
    turn("unsaved", { hasSavedReply: false }),
    turn("pending", { status: "waiting_for_input" }),
    turn("recent", {
      hasSavedReply: undefined,
      events: [{ id: "e", run_id: "recent", sequence: 1, type: "run.completed", timestamp: "", payload: { output_message_id: "m" } }],
    }),
    turn("here", { status: "waiting_for_input" }),
    turn("later"),
  ];

  assert.deepEqual(earlierReplyOptions(turns, "here").map(item => item.runId), ["recent", "first"]);
  assert.deepEqual(earlierReplyOptions(turns, "missing"), []);
  assert.deepEqual(earlierReplyOptions(turns, "first"), []);
  assert.deepEqual(earlierReplyOptions(turns, "task"), []);
  assert.equal(turns[0].runId, "first");
});
