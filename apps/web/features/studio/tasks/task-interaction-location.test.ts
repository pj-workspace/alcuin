import assert from "node:assert/strict";
import test from "node:test";
import type { Task, TaskApproval, TaskClarification } from "@alcuin/contracts";
import { findTaskInteraction, matchesTaskLink, taskLinkLanding } from "./task-interaction-location.ts";

const task: Task = {
  id: "earlier", thread_id: "thread", workspace_id: "workspace", goal: "Draft",
  status: "completed", created_at: "", updated_at: "", revision: 1,
  plan: { id: "plan", task_id: "earlier", updated_at: "", steps: [] },
};
const request = { id: "requested", step_id: "step", run_id: "run", attempt_id: "attempt" };
const approval: TaskApproval = {
  ...request, state: "pending", step_title: "Review", tool: "tool", title: "Review", description: "", arguments: {},
};
const question: TaskClarification = {
  ...request, status: "pending", question: "Which?", answer: null, options: [], created_at: "", answered_at: null,
};

test("a task link cannot resolve to the latest task, another thread or another workspace", () => {
  for (const candidate of [null, { ...task, id: "latest" }, { ...task, thread_id: "other" }, { ...task, workspace_id: "other" }]) {
    assert.equal(matchesTaskLink(candidate, "workspace", "thread", "earlier"), false);
  }
  assert.equal(matchesTaskLink(task, "workspace", "thread", ""), false);
  assert.equal(matchesTaskLink(task, "workspace", "thread", "earlier"), true);
});

test("open completed results and leave ongoing or stopped tasks on their plans", () => {
  assert.deepEqual(taskLinkLanding(task), { resultTaskId: task.id });
  for (const status of ["ready", "running", "paused", "failed", "cancelled", "waiting_for_user"] as const) {
    assert.deepEqual(taskLinkLanding({ ...task, status }), { documentTab: "plan" });
  }
});

test("pending interactions point at the correct step even after earlier receipts", () => {
  assert.deepEqual(taskLinkLanding({ ...task, status: "waiting_for_approval",
    approvals: [{ ...approval, id: "old", state: "approved" }, approval] }), { approvalId: approval.id, stepId: approval.step_id });
  assert.deepEqual(taskLinkLanding({ ...task, status: "waiting_for_user",
    clarifications: [{ ...question, id: "old", status: "answered" }, question] }), { inputId: question.id, stepId: question.step_id });
});

test("explicit receipt links retain their run, task and interaction identity", () => {
  const records = { ...task, clarifications: [question], approvals: [approval] };
  const location = { threadId: task.thread_id, taskId: task.id, runId: "run" };
  const answer = { ...location, kind: "question", inputId: question.id } as const;
  assert.equal(findTaskInteraction(records, answer), question);
  assert.equal(findTaskInteraction(records, { ...location, kind: "approval", approvalId: approval.id }), approval);
  assert.equal(findTaskInteraction(records, { ...answer, runId: "other" }), undefined);
  assert.equal(findTaskInteraction(records, { ...answer, taskId: "other" }), undefined);
  assert.equal(findTaskInteraction(records, { ...location, kind: "task" }), undefined);
});
