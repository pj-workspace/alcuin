import assert from "node:assert/strict";
import test from "node:test";

import type { Task, TaskEvidence, TaskEvent } from "@alcuin/contracts";

import { remainingTaskEvidence, taskDocuments } from "./task-artifact-model.ts";

import { taskResultModel } from "./task-result-model.ts";
import { taskCitationPointer } from "./task-citation-pointer.ts";
import { initialTaskProjection, projectTaskEvents } from "./task-projection.ts";
import { initialTaskSessionState, taskSessionReducer } from "./task-session-reducer.ts";

const timestamp = "2026-08-30T00:00:00Z";

function task(status: Task["status"] = "ready"): Task {
  return {
    id: "tsk_1",
    workspace_id: "ws_1",
    thread_id: "thr_1",
    goal: "Produce an evidence-backed incident brief",
    status,
    plan: {
      id: "plan_1",
      task_id: "tsk_1",
      updated_at: timestamp,
      steps: [
        {
          id: "step_1",
          task_id: "tsk_1",
          ordinal: 0,
          title: "Collect evidence",
          description: "Read the approved sources.",
          status: "pending",
          attempts: [],
          evidence: [],
        },
        {
          id: "step_2",
          task_id: "tsk_1",
          ordinal: 1,
          title: "Write brief",
          description: "Synthesize the findings.",
          status: "pending",
          attempts: [],
          evidence: [],
        },
      ],
    },
    current_step_id: null,
    result: null,
    latest_checkpoint: null,
    pending_intervention: null,
    revision: 1,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function event(
  sequence: number,
  type: TaskEvent["type"],
  payload: Record<string, unknown> = {},
  stepId: string | null = null,
): TaskEvent {
  return {
    id: `event_${sequence}_${type}`,
    workspace_id: "ws_1",
    task_id: "tsk_1",
    sequence,
    type,
    timestamp: `2026-08-30T00:00:${String(sequence).padStart(2, "0")}Z`,
    step_id: stepId,
    payload,
  };
}

test("projects overlapping and out-of-order SSE pages exactly once", () => {
  const page = [
    event(3, "task.step.completed", {}, "step_1"),
    event(1, "task.started"),
    event(2, "task.step.started", {}, "step_1"),
  ];
  const projected = projectTaskEvents(initialTaskProjection(task()), page);
  assert.deepEqual(projected.events.map((item) => item.sequence), [1, 2, 3]);
  assert.equal(projected.task?.status, "running");
  assert.equal(projected.task?.plan.steps[0]?.status, "completed");
  assert.equal(projected.progress.percent, 50);

  const replayed = projectTaskEvents(projected, [page[1], page[0]]);
  assert.strictEqual(replayed, projected, "an overlapping reconnect page is an idempotent no-op");
});

test("a later stale step event cannot move progress backwards", () => {
  const projected = projectTaskEvents(initialTaskProjection(task()), [
    event(1, "task.started"),
    event(2, "task.step.completed", {}, "step_1"),
    event(3, "task.step.started", {}, "step_1"),
  ]);
  assert.equal(projected.task?.plan.steps[0]?.status, "completed");
  assert.equal(projected.progress.completed, 1);
  assert.equal(projected.progress.percent, 50);
});

test("terminal task state absorbs late running and waiting events", () => {
  const projected = projectTaskEvents(initialTaskProjection(task("running")), [
    event(1, "task.step.completed", {}, "step_1"),
    event(2, "task.step.completed", {}, "step_2"),
    event(3, "task.completed", { result: { content: "Done", content_type: "text/markdown" } }),
    event(4, "task.resumed"),
    event(5, "task.waiting_for_user", {}, "step_2"),
  ]);
  assert.equal(projected.task?.status, "completed");
  assert.equal(projected.terminalSequence, 3);
  assert.equal(projected.progress.percent, 100);
});

test("terminal event absorbs a late step event without corrupting the plan", () => {
  const projected = projectTaskEvents(initialTaskProjection(task("running")), [
    event(1, "task.step.completed", {}, "step_1"),
    event(2, "task.completed", { result: { content: "Done", content_type: "text/markdown" } }),
    event(3, "task.step.started", {}, "step_2"),
  ]);
  assert.equal(projected.task?.status, "completed");
  assert.equal(projected.task?.plan.steps[1]?.status, "pending");
  assert.equal(projected.terminalSequence, 2);
  assert.equal(projected.lastSequence, 3, "the reconnect cursor still advances past an absorbed frame");
});

test("evidence and interventions replay into operator-safe projections", () => {
  const projected = projectTaskEvents(initialTaskProjection(task("running")), [
    event(1, "task.evidence.added", {
      evidence: {
        id: "evidence_1",
        task_id: "tsk_1",
        step_id: "step_1",
        kind: "citation",
        label: "Incident timeline",
        summary: "Primary timeline source",
        source_uri: "https://example.com/timeline",
        created_at: timestamp,
      },
    }, "step_1"),
    event(2, "task.intervention.queued", {
      intervention: {
        id: "intervention_1",
        task_id: "tsk_1",
        kind: "steer",
        status: "pending",
        message: "Use the corrected incident window.",
        created_at: timestamp,
      },
    }),
    event(3, "task.intervention.applied", {
      intervention: {
        id: "intervention_1",
        task_id: "tsk_1",
        kind: "steer",
        status: "applied",
        message: "Use the corrected incident window.",
        created_at: timestamp,
      },
    }),
  ]);
  assert.equal(projected.task?.evidence.length, 1);
  assert.equal(projected.task?.plan.steps[0]?.evidence.length, 1);
  assert.equal(projected.task?.pending_intervention, null);
});

test("step completion payload evidence updates the cross-step Evidence view", () => {
  const projected = projectTaskEvents(initialTaskProjection(task("running")), [
    event(1, "task.step.completed", {
      evidence: [{
        id: "evidence_from_step",
        task_id: "tsk_1",
        step_id: "step_1",
        kind: "tool_result",
        label: "Search result",
        summary: "Verified result",
        created_at: timestamp,
      }],
    }, "step_1"),
  ]);
  assert.equal(projected.task?.plan.steps[0]?.evidence.length, 1);
  assert.equal(projected.task?.evidence[0]?.id, "evidence_from_step");
});

test("session reducer preserves projection across reconnect and de-duplicates commands", () => {
  let state = taskSessionReducer(initialTaskSessionState, { type: "hydrate.completed", task: task() });
  state = taskSessionReducer(state, { type: "stream.disconnected" });
  assert.equal(state.phase, "reconnecting");
  state = taskSessionReducer(state, { type: "events.received", events: [event(1, "task.started")] });
  assert.equal(state.phase, "ready");
  state = taskSessionReducer(state, { type: "command.requested", pending: { id: "cmd_1", command: "pause" } });
  const duplicate = taskSessionReducer(state, { type: "command.requested", pending: { id: "cmd_1", command: "pause" } });
  assert.strictEqual(duplicate, state);
  assert.equal(state.pendingCommands.length, 1);
});

test("question boundaries preserve the original attempt and select the newly waiting step once", () => {
  const base = task("running");
  base.plan.steps[1].attempts = [{ id: "att", task_id: base.id, step_id: "step_2", run_id: "run", status: "running", number: 1 }];
  const boundary = { input_id: "input", attempt_id: "att", run_id: "run" };
  let session = taskSessionReducer(initialTaskSessionState, { type: "hydrate.completed", task: base });
  session = taskSessionReducer(session, { type: "events.received", events: [event(1, "task.waiting_for_user", boundary, "step_2")] });
  assert.equal(session.projection.task?.plan.steps[1].attempts[0].status, "waiting_for_user");
  const waiting = { ...base, revision: 2, clarifications: [{
    id: "input", attempt_id: "att", step_id: "step_2", run_id: "run", status: "pending" as const,
    question: "Which group?", options: ["A"], answer: null, created_at: timestamp, answered_at: null,
  }] };
  session = taskSessionReducer(session, { type: "snapshot.received", task: waiting });
  assert.equal(session.selectedStepId, "step_2");
  session = taskSessionReducer(session, { type: "step.selected", stepId: "step_1" });
  session = taskSessionReducer(session, { type: "snapshot.received", task: waiting });
  assert.equal(session.selectedStepId, "step_1");
  session = taskSessionReducer(session, { type: "events.received", events: [event(2, "task.resumed", boundary, "step_2")] });
  const resumed = session.projection.task?.plan.steps[1];
  assert.equal(resumed?.status, "running");
  assert.deepEqual(resumed?.attempts.map(attempt => [attempt.id, attempt.status]), [["att", "running"]]);
  assert.equal(taskSessionReducer(session, { type: "snapshot.received", task: base }), session);
});

test("an archived clarification can be selected without adding its step to the active plan", () => {
  const edited = task("paused");
  edited.current_step_id = "step_2";
  edited.clarifications = [{ id: "input", step_id: "retired", step_title: "Original step",
    attempt_id: "att", run_id: "run", status: "answered", question: "Which group?", options: [],
    answer: "Readers", created_at: timestamp, answered_at: timestamp }];
  let session = taskSessionReducer(initialTaskSessionState, { type: "hydrate.completed", task: edited });
  session = taskSessionReducer(session, { type: "step.selected", stepId: "retired" });
  session = taskSessionReducer(session, { type: "snapshot.received", task: edited });
  assert.equal(session.selectedStepId, "retired");
  assert.equal(session.projection.task?.current_step_id, "step_2");
  assert.deepEqual(session.projection.task?.plan.steps.map(step => step.id), ["step_1", "step_2"]);
});

test("citation evidence uses its own step attempt across retries", () => {
  const record = task();
  const step = record.plan.steps[0];
  step.attempts = ["old", "new"].map((id, index) => ({
    id, task_id: record.id, step_id: step.id, number: index + 1, status: "completed", run_id: `run_${id}`,
  }));
  const citation: TaskEvidence = { id: "evidence", task_id: record.id, step_id: step.id, attempt_id: "old",
    kind: "citation", resource_id: "retrieval_event", label: "Source", summary: "", created_at: timestamp };
  assert.deepEqual(taskCitationPointer(record, citation), { event_id: "retrieval_event", run_id: "run_old" });
  for (const missing of [{ attempt_id: null }, { step_id: "step_2" }, { task_id: "other" }, { resource_id: null }]) {
    assert.equal(taskCitationPointer(record, { ...citation, ...missing }), null);
  }
  step.attempts[0].run_id = null;
  assert.equal(taskCitationPointer(record, citation), null);
});

test("a Task summary resolves citations in the exact originating step", () => {
  const record = task();
  const steps = record.plan.steps.map(step => {
    const runId = "run_" + step.id;
    step.attempts = [{ id: "attempt_" + step.id, task_id: record.id, step_id: step.id, run_id: runId, number: 1, status: "completed" }];
    return { step_id: step.id, run_id: runId, summary: "Report [[cite:s1]]" };
  });
  record.result = { summary: steps[1].summary, steps, summary_run_id: steps[1].run_id };
  assert.equal(taskResultModel(record)?.source?.runId, steps[1].run_id);
  assert.deepEqual(taskResultModel(record)?.steps.map(s => s.runId), [steps[0].run_id]);
  delete record.result.summary_run_id;
  assert.equal(taskResultModel(record)?.source, undefined, "identical legacy summaries cannot identify an originating run");
  steps[0].summary = "Earlier inspection";
  assert.equal(taskResultModel(record)?.source?.runId, steps[1].run_id);
  steps[1].run_id = steps[0].run_id;
  assert.equal(taskResultModel(record)?.source?.runId, null, "a saved summary cannot borrow a sibling's run");
  record.result.content = "Independent document";
  assert.equal(taskResultModel(record)?.source, undefined);
});

test("document links use the latest persisted label per step and resource and preserve raw events", () => {
  const snapshot = { ...task(), evidence: [] as TaskEvidence[] };
  const base: TaskEvidence = { id: "e1", task_id: snapshot.id, step_id: snapshot.plan.steps[0].id,
    kind: "artifact", label: "Draft", summary: "document", resource_id: "a", created_at: timestamp };
  snapshot.evidence = [base, { ...base, id: "e2", label: "Final", created_at: "2026-09-01" },
    { ...base, id: "e3", resource_id: "b" }, { ...base, id: "e4", step_id: "previous" },
    { ...base, id: "e5", resource_id: " " }, { ...base, id: "e6", kind: "note" }];
  snapshot.plan.steps[0].evidence = [base];
  assert.deepEqual(taskDocuments(snapshot).map(doc => [doc.artifactId, doc.stepId, doc.title]), [
    ["a", base.step_id, "Final"], ["b", base.step_id, "Draft"], ["a", "previous", "Draft"],
  ]);
  assert.equal(snapshot.evidence.length, 6);
});

test("replace only document evidence already represented by a link in that step", () => {
  const base: TaskEvidence = { id: "linked", task_id: "t", step_id: "step", kind: "artifact",
    resource_id: "doc", label: "Document", summary: "", created_at: timestamp };
  const evidence: TaskEvidence[] = [base, { ...base, id: "repeated" },
    { ...base, id: "source", source_uri: "https://example.org/source" },
    { ...base, id: "previous-step", step_id: "previous" }, { ...base, id: "missing", resource_id: null },
    { ...base, id: "different", resource_id: "another" }, { ...base, id: "note", kind: "note" }];
  const docs = [{ artifactId: "doc", stepId: "step", title: "Document", createdAt: timestamp }];
  assert.deepEqual(remainingTaskEvidence(evidence, docs).map(item => item.id),
    ["source", "previous-step", "missing", "different", "note"]);
  assert.equal(remainingTaskEvidence([base], docs).length, 0);
  assert.equal(evidence.length, 7);
});
