import assert from "node:assert/strict";
import test from "node:test";
import type { Task, TaskStep } from "@alcuin/contracts";
import { availableStepReplies, matchesStepReply } from "./task-result-model.ts";

function step(id: string, ordinal: number): TaskStep {
  return {
    id, task_id: "task", title: "Review", ordinal, description: "", status: "completed", evidence: [],
    attempts: [{ id: `attempt_${id}`, number: 1, task_id: "task", step_id: id, run_id: `run_${id}`, status: "completed" }],
  };
}

function task(status: Task["status"] = "paused"): Task {
  return {
    id: "task", thread_id: "thread", workspace_id: "workspace", goal: "Review", status,
    plan: { id: "plan", task_id: "task", updated_at: "", steps: [step("a", 0), step("b", 1)] },
    revision: 2, created_at: "", updated_at: "",
  };
}

test("completed steps remain readable during decisions, pauses and stops without trusting a checkpoint or partial result", () => {
  for (const status of ["running", "waiting_for_user", "waiting_for_approval", "pause_requested", "paused",
    "cancel_requested", "cancelled", "failed"] as const) {
    const record = task(status);
    const [first, second] = record.plan.steps;
    second.status = status === "waiting_for_approval" ? status : "waiting_for_user";
    record.latest_checkpoint = { id: "old", task_id: record.id, task_revision: 1, sequence: 1,
      completed_step_ids: ["b"], created_at: "" };
    record.result = { steps: [{ step_id: "a", run_id: "old", message_id: "old", summary: "stale" }] };
    const citation = { id: "cite", task_id: "task", step_id: "a", attempt_id: "attempt_a",
      kind: "citation" as const, label: "", summary: "", created_at: "" };
    first.evidence.push({ ...citation, attempt_id: "old" }, { ...citation, step_id: "b" });
    assert.deepEqual(availableStepReplies(record), [{
      id: "a", ordinal: 0, title: "Review", content: "", completedReply: true, needsFullText: true,
      attemptId: "attempt_a", runId: "run_a", messageId: null, hasSources: false,
    }], status);
    first.evidence.push(citation);
    assert.equal(availableStepReplies(record)[0].hasSources, true);
  }
});

test("a retry invalidates the previous reply even when the step has not caught up", () => {
  const record = task();
  const [first, second] = record.plan.steps;
  first.attempts.push({ ...first.attempts[0], id: "retry", number: 2, run_id: "new", status: "failed" });
  assert.deepEqual(availableStepReplies(record).map(item => item.id), ["b"]);
  first.attempts[1].status = "completed";
  assert.equal(availableStepReplies(record)[0].runId, "new");
  second.status = "skipped";
  first.attempts = [];
  assert.deepEqual(availableStepReplies(record), []);
});

test("foreign or malformed identities cannot supply an original", () => {
  const record = task();
  const [first] = record.plan.steps;
  record.plan.steps = [first];
  const attempt = first.attempts[0];
  for (const run_id of [null, undefined, "", " ", " run", 42]) {
    Object.assign(attempt, { run_id });
    assert.deepEqual(availableStepReplies(record), []);
  }
  attempt.run_id = "run_a";
  for (const changes of [{ task_id: "other" }, { step_id: "b" }, { id: "" }]) {
    first.attempts = [{ ...attempt, ...changes }];
    assert.deepEqual(availableStepReplies(record), []);
  }
  first.attempts = [attempt];
  first.task_id = "other";
  assert.deepEqual(availableStepReplies(record), []);
  first.task_id = record.id;
  record.plan.task_id = "other";
  assert.deepEqual(availableStepReplies(record), []);
});

test("duplicate step, attempt or run IDs are ambiguous even across unfinished attempts", () => {
  for (const key of ["step", "attempt", "run"]) {
    const record = task();
    const [first, second] = record.plan.steps;
    second.status = "running";
    if (key === "step") second.id = first.id;
    if (key === "attempt") second.attempts[0].id = first.attempts[0].id;
    if (key === "run") second.attempts[0].run_id = first.attempts[0].run_id;
    assert.deepEqual(availableStepReplies(record), [], key);
  }
});

test("completed tasks require verified saved replies and place the summary source in plan order", () => {
  const record = task("completed");
  assert.deepEqual(availableStepReplies(record), []);
  const source = { step_id: "b", run_id: "run_b", summary: "Final", message_id: "msg" };
  const preview = { step_id: "a", run_id: "run_a", summary: "Draft", summary_truncated: true };
  record.result = { summary: "Final", summary_run_id: "run_b", steps: [source, preview] };
  const replies = availableStepReplies(record);
  assert.deepEqual(replies.map(item => [item.id, item.content, item.messageId, item.needsFullText]),
    [["a", "Draft", null, true], ["b", "Final", "msg", false]]);
  preview.run_id = "stale";
  assert.deepEqual(availableStepReplies(record), [replies[1]]);
  record.plan.steps[0].attempts[0].run_id = source.run_id;
  assert.deepEqual(availableStepReplies(record), []);
});

test("a reply without a saved preview still requires a matching thread, run, message ID and nonblank body", () => {
  const [item] = availableStepReplies(task());
  const reply = { thread_id: "thread", run_id: "run_a", message_id: "msg", text: "  原文 🌙\n" };
  assert.equal(matchesStepReply(item, "thread", reply), true);
  for (const change of [{ thread_id: "other" }, { run_id: "run_b" }, { message_id: " " }, { text: "" }, { text: "\n  " }]) {
    assert.equal(matchesStepReply(item, "thread", { ...reply, ...change }), false);
  }
});
