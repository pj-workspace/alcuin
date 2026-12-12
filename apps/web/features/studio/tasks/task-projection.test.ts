import assert from "node:assert/strict";
import test from "node:test";

import type { Task, TaskApproval, TaskClarification, TaskEvidence, TaskEvent, TaskIntervention } from "@alcuin/contracts";

import { remainingTaskEvidence, taskDocuments } from "./task-artifact-model.ts";

import { availableStepReplies, guidanceMatchesReply, matchesStepReply, resultDecisionGroups, taskResultModel } from "./task-result-model.ts";
import { taskCitationPointer } from "./task-citation-pointer.ts";
import { canWithdrawGuidance, guidanceDestinations, initialTaskProjection, projectTaskEvents, shouldRefreshGuidance } from "./task-projection.ts";
import { initialTaskSessionState, taskSessionReducer, withdrawalCommand } from "./task-session-reducer.ts";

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

test("live replies require a bound completed attempt and step, and replay cannot reassign the Run", () => {
  const attempt = (sequence: number, run_id: string) => ({
    ...event(sequence, "task.attempt.completed", { run_id }, "step_1"), attempt_id: "at_1",
  });
  const linked = projectTaskEvents(initialTaskProjection(task("running")), [
    event(1, "task.step.started", {}, "step_1"), attempt(2, "r1"),
  ]);
  assert.deepEqual(availableStepReplies(linked.task!), []);
  const live = projectTaskEvents(linked, [
    { ...event(3, "task.step.completed", {}, "step_1"), workspace_id: "other" },
    attempt(4, "r2"),
  ]);
  assert.deepEqual(availableStepReplies(live.task!), []);
  const settled = projectTaskEvents(live, [event(3, "task.step.completed", { output: { run_id: "wrong" } }, "step_1")]);
  assert.deepEqual(availableStepReplies(settled.task!).map(step => step.runId), ["r1"]);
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

test("failure waits for retry and only an explicit retry reopens the step", () => {
  const started = event(1, "task.started");
  const failure = event(3, "task.step.failed", { step_id: "step_1" });
  const queued = event(4, "task.intervention.steered", { intervention_id: "g", kind: "steer", content: "Try again" });
  const failed = projectTaskEvents(initialTaskProjection(task()), [
    queued, failure, started, event(2, "task.step.started", {}, "step_1"),
  ]);
  assert.equal(failed.task?.status, "waiting_for_user");
  assert.equal(failed.task?.current_step_id, "step_1");
  assert.equal(failed.task?.plan.steps[0].status, "failed");
  const snapshot = { ...failed.task!, error: "Run failed" };
  const replay = projectTaskEvents(initialTaskProjection(snapshot), failed.events);
  assert.equal(replay.task?.status, "waiting_for_user");
  const retry = event(5, "task.step.retry_requested", { step_id: "step_1", next_attempt: 2 });
  const applied = event(6, "task.intervention.applied", { intervention_id: "g", step_id: "step_1", attempt_id: "second" });
  const running = projectTaskEvents(replay, [applied, retry, failure]);
  assert.equal(running.task?.status, "running");
  assert.equal(running.task?.error, null);
  assert.equal(running.task?.plan.steps[0].status, "running");
  assert.equal(running.task?.plan.steps[0].completed_at, null);
  assert.equal(running.task?.interventions[0].target_attempt_id, "second");
  const done = event(7, "task.step.completed", {}, "step_1");
  const completed = projectTaskEvents(projectTaskEvents(replay, [done]), [retry, applied]);
  assert.equal(completed.task?.plan.steps[0].status, "completed");
  assert.equal(completed.task?.plan.steps[0].completed_at, done.timestamp);
  assert.equal(completed.progress.percent, 50);
  for (const status of ["pause_requested", "cancel_requested"] as const) {
    assert.equal(projectTaskEvents(initialTaskProjection(task(status)), [failure]).task?.status, status);
  }
});

test("a continuation recalculates progress against the expanded plan even across overlapping pages", () => {
  const base = task("running");
  base.plan.steps.pop();
  const done = event(1, "task.step.completed", {}, "step_1");
  const original = projectTaskEvents(initialTaskProjection(base), [done]);
  assert.equal(original.progress.percent, 100);
  const continuation = event(2, "task.plan.updated", {
    reason: "pending_intervention_continuation", intervention_id: "g",
    steps: [{ id: "step_1", title: "Collect evidence", status: "completed" }, { id: "extra", title: "Apply guidance" }],
  });
  const expanded = projectTaskEvents(original, [event(3, "task.step.started", {}, "extra"), continuation, done]);
  assert.deepEqual(expanded.progress, { completed: 1, total: 2, percent: 50 });
  const complete = projectTaskEvents(expanded, [event(4, "task.step.completed", {}, "extra"), continuation]);
  assert.equal(complete.progress.percent, 100);
});

test("a terminal snapshot keeps the final plan and attempts when an old page arrives", () => {
  const base = task("completed");
  for (const step of base.plan.steps) step.status = "completed";
  const projected = projectTaskEvents(initialTaskProjection(base), [
    event(1, "task.plan.updated", { steps: [{ id: "retired", title: "Earlier plan" }] }),
    event(2, "task.step.failed", {}, "step_1"),
    event(3, "task.step.retry_requested", {}, "step_1"),
    event(4, "task.completed"),
  ]);
  assert.deepEqual(projected.task?.plan, base.plan);
  assert.equal(projected.task?.status, "completed");
  assert.equal(projected.terminalSequence, 4);
  assert.equal(projected.progress.percent, 100);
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

function guidance(id: string): TaskIntervention {
  return { id, task_id: "tsk_1", kind: "queue", status: "pending", message: "Adjust " + id, created_at: timestamp };
}

test("ordered guidance survives out-of-order pages, sparse settlements and duplicate enqueue", () => {
  const first = event(1, "task.intervention.queued", { intervention_id: "a", kind: "queue", content: "First", step_id: "origin" });
  const second = event(2, "task.intervention.steered", { intervention_id: "b", kind: "steer", content: "Second" });
  const applied = event(3, "task.intervention.applied", { intervention_id: "a", step_id: "step_2", attempt_id: "attempt" });
  const withdrawn = event(4, "task.intervention.rejected", { intervention_id: "b", reason: "withdrawn" });
  const queued = projectTaskEvents(initialTaskProjection(task("running")), [second, first]);
  assert.equal(queued.task?.pending_intervention?.id, "a");
  assert.ok(queued.task?.interventions.every(canWithdrawGuidance));
  const advanced = projectTaskEvents(queued, [applied, first]);
  assert.equal(advanced.task?.pending_intervention?.id, "b");
  assert.equal(advanced.task?.interventions[0].target_step_id, "step_2");
  assert.equal(advanced.task?.interventions[0].target_attempt_id, "attempt");
  assert.equal(advanced.task?.interventions[0].applied_at, applied.timestamp);
  assert.equal(queued.task?.interventions[0].status, "pending");
  const settled = projectTaskEvents(advanced, [withdrawn, event(5, first.type, first.payload)]);
  assert.deepEqual(settled.task?.interventions.map(item => [item.message, item.status, item.reason]), [
    ["First", "applied", undefined], ["Second", "rejected", "withdrawn"],
  ]);
  assert.equal(settled.task?.pending_intervention, null);
  const partial = projectTaskEvents(initialTaskProjection(task("running")), [withdrawn, applied]);
  assert.deepEqual(projectTaskEvents(partial, [second, first]).task?.interventions, settled.task?.interventions);
});

test("legacy submission steps cannot stand in for delivery and missing Run links trigger a refresh", () => {
  const snapshot = { ...task("running"), interventions: [guidance("a")] };
  const applied = event(2, "task.intervention.applied", { intervention_id: "a", kind: "queue", step_id: "origin" });
  assert.ok(shouldRefreshGuidance(snapshot, applied));
  const historical = projectTaskEvents(initialTaskProjection(snapshot), [applied]);
  assert.equal(historical.task?.interventions[0].target_step_id, null);
  assert.equal(shouldRefreshGuidance(historical.task, applied), false);
  const delivered = { ...guidance("a"), status: "applied" as const, target_step_id: "step_2", target_attempt_id: "attempt" };
  const completed = event(3, "task.step.completed", {}, "step_2");
  assert.ok(shouldRefreshGuidance({ ...snapshot, interventions: [delivered] }, completed));
  const linked = { ...snapshot, interventions: [{ ...delivered, target_run_id: "run" }] };
  assert.equal(shouldRefreshGuidance(linked, completed), false);
  assert.equal(shouldRefreshGuidance(linked, applied), false);
});

test("a refreshed snapshot wins over replay and keeps the exact attempt and Run", () => {
  const applied = { ...guidance("z"), status: "applied" as const, target_step_id: "step_2",
    target_attempt_id: "old", target_run_id: "run", applied_at: timestamp };
  const rejected = { ...guidance("a"), status: "rejected" as const, reason: "withdrawn" };
  const pending = guidance("p");
  const snapshot = { ...task("running"), revision: 4, interventions: [applied, rejected, pending] };
  let session = taskSessionReducer(initialTaskSessionState, { type: "hydrate.completed", task: snapshot, events: [
    event(1, "task.intervention.queued", { intervention_id: "a", kind: "queue", content: "old" }),
    event(2, "task.intervention.applied", { intervention_id: "z", attempt_id: "new" }),
  ] });
  assert.deepEqual(session.projection.task?.interventions, snapshot.interventions);
  assert.equal(session.projection.task?.pending_intervention?.id, "p");
  for (const stale of [{ ...snapshot, id: "other" }, { ...snapshot, revision: 3 }]) {
    assert.equal(taskSessionReducer(session, { type: "snapshot.received", task: stale }), session);
  }
  session = taskSessionReducer(session, { type: "events.received", events: [
    event(3, "task.cancelled"),
    event(4, "task.intervention.rejected", { intervention_id: "p", reason: "task_cancelled" }),
  ] });
  assert.equal(session.projection.task?.pending_intervention, null);
  assert.equal(session.projection.task?.interventions[2].reason, "task_cancelled");
  assert.equal(pending.status, "pending");
});

test("withdraw uses canonical CAS and an exact pending receipt without a message", () => {
  const item = guidance("b");
  const snapshot = { ...task("paused"), interventions: [guidance("a"), item], revision: 9 };
  assert.deepEqual(withdrawalCommand(snapshot, "b", "unique"), {
    command: "withdraw", intervention_id: "b", idempotency_key: "unique", expected_revision: 9, expected_status: "paused",
  });
  assert.throws(() => withdrawalCommand({ ...snapshot, status: "completed" }, "b", "unique"));
  for (const change of [{ kind: "interrupt" }, { status: "applied" }, { status: "rejected" },
    { task_id: "other" }, { id: "other" }, { target_step_id: "continuation" }] as const) {
    assert.throws(() => withdrawalCommand({ ...snapshot, interventions: [{ ...item, ...change }] }, "b", "unique"));
  }
  const legacy = initialTaskProjection({ ...task("running"), pending_intervention: item });
  assert.deepEqual(legacy.task?.interventions, [item]);
  const reserved = projectTaskEvents(legacy, [event(1, "task.plan.updated", {
    reason: "pending_intervention_continuation", intervention_id: "b",
    steps: [{ id: "continuation", title: "Apply guidance" }],
  })]);
  assert.equal(reserved.task?.pending_intervention?.target_step_id, "continuation");
  assert.equal(canWithdrawGuidance(reserved.task!.interventions[0]), false);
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
  const boundary = { input_id: "input", attempt_id: "att", run_id: "run", status: "pending" };
  let session = taskSessionReducer(initialTaskSessionState, { type: "hydrate.completed", task: base });
  session = taskSessionReducer(session, { type: "events.received", events: [event(1, "task.waiting_for_user", boundary, "step_2")] });
  assert.equal(session.projection.task?.plan.steps[1].status, "waiting_for_user");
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

test("only complete task replies from the last attempt can supply a full original", () => {
  const record = task("completed");
  const step = record.plan.steps[0];
  step.status = "completed";
  step.attempts = ["old", "new"].map((id, index) => ({
    id, task_id: record.id, step_id: step.id, number: index + 1, status: "completed", run_id: `run_${id}`,
  }));
  const summary = "🌍".repeat(4_000);
  const saved = { step_id: step.id, run_id: "run_new", summary, message_id: "msg", summary_truncated: undefined as boolean | undefined };
  record.result = { steps: [saved], summary, summary_run_id: "run_new" };
  const source = () => taskResultModel(record)!.source!;
  const reply = { run_id: "run_new", message_id: "msg", thread_id: record.thread_id, text: summary + "Full ending" };
  assert.equal(source().needsFullText, true);
  assert.equal(matchesStepReply(source(), record.thread_id, reply), true);
  for (const change of [{ text: "unrelated" }, { run_id: "different" }, { thread_id: "other" }, { message_id: "old" }]) {
    assert.equal(matchesStepReply(source(), record.thread_id, { ...reply, ...change }), false);
  }
  saved.summary_truncated = false;
  assert.equal(source().needsFullText, false);
  step.status = "skipped";
  assert.equal(source().completedReply, false);
  step.status = "completed";
  step.attempts[1].status = "failed";
  assert.equal(source().completedReply, false);
  saved.run_id = "run_old";
  assert.equal(taskResultModel(record)!.steps[0].completedReply, false);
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

function taskWithDecisions() {
  const record = task("completed");
  const steps = record.plan.steps.map(step => {
    step.status = "completed";
    step.title = "Review";
    step.attempts = ["old", "final"].map((key, i) => ({
      id: key + step.id, task_id: record.id, step_id: step.id, number: i + 1,
      status: "completed", run_id: "run_" + key + step.id,
    }));
    return { step_id: step.id, run_id: step.attempts[1].run_id, summary: "Reply " + step.ordinal };
  });
  record.result = { steps, summary: steps[1].summary, summary_run_id: steps[1].run_id };
  const input: TaskClarification = {
    id: "question", run_id: steps[0].run_id!, step_id: steps[0].step_id, attempt_id: record.plan.steps[0].attempts[1].id,
    status: "answered", question: "For whom?", options: [], answer: "Everyone", created_at: timestamp, answered_at: timestamp,
  };
  const action: TaskApproval = {
    id: "action", step_id: steps[1].step_id, run_id: steps[1].run_id!, attempt_id: record.plan.steps[1].attempts[1].id,
    step_title: "Review", title: "Share", tool: "share", description: "", arguments: { extra: "not included" },
    state: "failed", decision: "approved", note: "Once only", decided_at: timestamp,
  };
  record.clarifications = [input];
  record.approvals = [action];
  return { record, input, action };
}

test("result records belong to the exact visible reply, even for repeated step titles and retries", () => {
  const { record, input, action } = taskWithDecisions();
  const { steps, source } = taskResultModel(record)!;
  const visible = [source, ...steps];
  const old = record.plan.steps[0].attempts[0];
  record.clarifications!.push(
    { ...input, id: "retry", attempt_id: old.id, run_id: old.run_id! },
    { ...input, id: "mismatch", attempt_id: old.id },
    { ...input, id: "pending", status: "pending" },
    { ...input, id: "closed", status: "cancelled" },
  );
  record.approvals!.push(
    { ...action, id: "wrong-run", run_id: input.run_id },
    { ...action, id: "wrong-step", step_id: input.step_id },
    { ...action, id: "pending", state: "pending" },
    { ...action, id: "no-decision", decision: null, state: "succeeded" },
  );
  const groups = resultDecisionGroups(record, visible);
  assert.deepEqual(groups.map(group => group.entries.map(item => item.id)), [["question"], ["action"]]);
  assert.deepEqual(resultDecisionGroups(record, [source]), [groups[1]]);
  assert.deepEqual(resultDecisionGroups(record, steps), [groups[0]]);
  record.plan.steps[1].attempts[1].status = "interrupted";
  assert.deepEqual(resultDecisionGroups(record, [taskResultModel(record)!.source]), []);
});

test("records retain the user's choice separately from tool outcomes and omit unrelated fields", () => {
  const { record, input, action } = taskWithDecisions();
  const { steps, source } = taskResultModel(record)!;
  input.status = "skipped";
  const groups = () => resultDecisionGroups(record, [source, ...steps]);
  assert.deepEqual(groups()[0].entries, [{ kind: "question", id: input.id, at: timestamp,
    question: input.question, skipped: true, answer: null }]);
  for (const state of ["succeeded", "failed", "approved", "unavailable", "denied"] as const) {
    action.state = state;
    action.decision = state === "denied" ? "denied" : "approved";
    assert.deepEqual(groups()[1].entries, [{ kind: "action", id: action.id, at: timestamp,
      title: action.title, tool: action.tool, note: action.note, decision: action.decision, preview: undefined,
      outcome: state === "denied" ? null : state === "approved" || state === "unavailable" ? "unconfirmed" : state }]);
  }
  action.arguments_partial = true;
  action.arguments = { file_name: "Report" };
  const entry = groups()[1].entries[0];
  assert.equal(entry.kind, "action");
  assert.deepEqual(entry.preview, { fields: [{ label: "file name", value: "Report" }], partial: true });
});

test("completed task summaries use the same localized scalar preview as confirmations", () => {
  const { record, action } = taskWithDecisions();
  action.approval_labels = { zh: { title: "分享文件", fields: { file_name: "文件名" } } };
  action.arguments_partial = false;
  action.arguments = { file_name: "Report", extra: { body: "private" } };
  const { source } = taskResultModel(record)!;
  const entry = resultDecisionGroups(record, [source], "zh")[0].entries[0];
  assert.equal(entry.kind, "action");
  assert.equal(entry.title, "分享文件");
  assert.deepEqual(entry.preview, { fields: [{ label: "文件名", value: "Report" }], partial: true });
});

test("requested steps survive replay separately from the origin, assignment, and withdrawal", () => {
  const original = task("waiting_for_user");
  original.plan.steps[0].status = "waiting_for_user";
  const request = event(1, "task.intervention.steered", {
    intervention_id: "p", kind: "steer", content: "Summarize", step_id: "step_1", requested_step_id: "step_2",
  });
  const scheduled = projectTaskEvents(initialTaskProjection(original), [request]);
  const item = scheduled.task!.interventions[0];
  assert.equal(item.requested_step_id, "step_2");
  assert.equal(item.target_step_id, undefined);
  assert.ok(canWithdrawGuidance(item));
  assert.deepEqual(guidanceDestinations(scheduled.task!).map(({ number, reserved }) => [number, reserved]), [[2, true]]);
  const rejected = projectTaskEvents(scheduled, [event(2, "task.intervention.rejected", {
    intervention_id: "p", reason: "withdrawn",
  })]);
  assert.equal(rejected.task!.interventions[0].requested_step_id, "step_2");
  assert.equal(guidanceDestinations(rejected.task!)[0].reserved, false);
  const applied = projectTaskEvents(scheduled, [event(2, "task.intervention.applied", {
    intervention_id: "p", step_id: "step_2", attempt_id: "try",
  }), request]);
  assert.equal(applied.task!.interventions[0].target_step_id, "step_2");
  assert.equal(applied.task!.interventions[0].requested_step_id, "step_2");
  assert.ok(!canWithdrawGuidance(applied.task!.interventions[0]));
});

test("only fresh steps in the active task can receive a reservation", () => {
  const t = task("paused");
  t.plan.steps[0].started_at = timestamp;
  t.plan.steps[1].task_id = "unrelated";
  assert.deepEqual(guidanceDestinations(t), []);
  t.plan.steps[1].task_id = t.id;
  t.pending_intervention = { ...guidance("reserved"), target_step_id: "step_2" };
  assert.equal(guidanceDestinations(t)[0].reserved, true);
  t.plan.steps[1].attempts.push({ id: "a", step_id: "step_2", task_id: t.id, status: "interrupted", number: 1 });
  assert.deepEqual(guidanceDestinations(t), []);
});

test("guidance only links to its verified completed reply, even for steps with identical titles", () => {
  const { record } = taskWithDecisions();
  const { steps, source } = taskResultModel(record)!;
  const step = source!;
  const note: TaskIntervention = { ...guidance("delivered"), status: "applied", requested_step_id: step.id,
    target_step_id: step.id, target_attempt_id: step.attemptId, target_run_id: step.runId };
  assert.ok(guidanceMatchesReply(record.id, note, step));
  assert.ok(guidanceMatchesReply(record.id, { ...note, requested_step_id: null }, step));
  assert.equal(guidanceMatchesReply(record.id, note, steps[0]), false);
  assert.equal(guidanceMatchesReply(record.id, note, { ...step, completedReply: false }), false);
  for (const change of [{ task_id: "other" }, { status: "rejected" }, { status: "pending" }, { kind: "interrupt" },
    { target_step_id: null }, { requested_step_id: steps[0].id }, { target_attempt_id: "previous" }, { target_run_id: null }] as const) {
    assert.equal(guidanceMatchesReply(record.id, { ...note, ...change }, step), false);
  }
});
