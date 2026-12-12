import assert from "node:assert/strict";
import test from "node:test";

import type { ArtifactReferenceMessagePart, AttachmentPassageMessagePart, ExecutionEvent, ThreadDetail } from "@alcuin/contracts";
import { afterReplyState, followupStopState } from "./followup-stop-state.ts";
import { stopRecoveryDelay } from "./stop-recovery.ts";
import { toolDisplayStatus } from "./run-stop-display.ts";

test("stop trace presentation closes questions without inventing execution results", () => {
  assert.equal(toolDisplayStatus("running", "human.ask", "cancel_requested"), "stopped");
  assert.equal(toolDisplayStatus("running", "human.ask", "cancelled"), "stopped");
  assert.equal(toolDisplayStatus("running", "records.update", "cancel_requested"), "running");
  assert.equal(toolDisplayStatus("running", "knowledge.search", "cancelled"), "stopped");
  assert.equal(toolDisplayStatus("success", "records.update", "cancelled"), "success");
  assert.equal(toolDisplayStatus("error", "records.update", "cancelled"), "error");
  assert.equal(toolDisplayStatus("running", "human.ask", "waiting_for_input"), "running");
});

test("stop recovery reaches a finite retry boundary", () => {
  assert.deepEqual([0, 1, 2, 3, 4].map(stopRecoveryDelay), [1000, 2000, 4000, 8000, null]);
});

import {
  initialThreadSessionState,
  isCurrentSubmissionScope,
  optimisticTurn,
  savedReplyKind,
  threadSessionReducer,
  turnsFromThreadDetail,
} from "./thread-session-reducer.ts";

const artifactSnapshot: ArtifactReferenceMessagePart = {
  type: "artifact_reference", artifact_id: "art_1", version: 2,
  title: "Saved draft", content_type: "text/markdown", source_run_id: "run_origin",
  source_run_status: "cancelled",
  sha256: "a".repeat(64), content: "Saved version two",
};

test("submission scope rejects navigation and late errors while allowing its created thread", () => {
  const original = { agentId: "agt_1", threadId: null as string | null };
  assert.equal(isCurrentSubmissionScope(original, original, true, null), true);
  original.threadId = "thr_created";
  assert.equal(isCurrentSubmissionScope(original, original, true, "thr_created"), true);
  assert.equal(isCurrentSubmissionScope(original, { agentId: "agt_1", threadId: "thr_other" }, true, "thr_created"), false);
  assert.equal(isCurrentSubmissionScope(original, { ...original }, true, "thr_created"), false, "navigating away and back must not revive an old response");
  assert.equal(isCurrentSubmissionScope(original, original, false, "thr_created"), false);
  assert.equal(isCurrentSubmissionScope(original, original, true, "thr_other"), false);
});

test("canonical references replace only the target turn without disturbing stream state", () => {
  const turn = { ...optimisticTurn("run_1", "Revise", [], [{ ...artifactSnapshot, sha256: "" }]), runId: "run_1", assistantText: "Streaming answer" };
  const other = { ...optimisticTurn("run_2", "Other", []), runId: "run_2" };
  const state = { ...initialThreadSessionState, thread: detail.thread, turns: [turn, other], phase: "streaming" as const, activeRunId: "run_2" };
  const message = { ...detail.messages.find((item) => item.role === "user")!, parts: [{ ...artifactSnapshot }] };
  const next = threadSessionReducer(state, { type: "references.hydrated", threadId: "thr_1", runId: "run_1", message });
  assert.deepEqual(next.turns[0]?.artifactReferences, [artifactSnapshot]);
  assert.equal(next.turns[0]?.assistantText, "Streaming answer");
  assert.equal(next.turns[1], other);
  assert.equal(next.phase, "streaming");
  assert.equal(next.activeRunId, "run_2");
  assert.equal(threadSessionReducer(state, { type: "references.hydrated", threadId: "another_thread", runId: "run_1", message }), state);
  assert.equal(threadSessionReducer(state, { type: "references.hydrated", threadId: "thr_1", runId: "run_2", message }), state);
});

test("optimistic turns retain independent saved artifact snapshots", () => {
  const reference = { ...artifactSnapshot };
  const turn = optimisticTurn("pending_1", "Revise", [], [reference]);
  reference.content = "Later local edits";
  assert.deepEqual(turn.artifactReferences, [artifactSnapshot]);
  assert.deepEqual(optimisticTurn("pending_2", "Next", []).artifactReferences, []);
});

test("history restores artifact snapshots on their own run without following later versions", () => {
  const history = structuredClone(detail);
  const user = history.messages.find((message) => message.role === "user")!;
  user.parts.push({ ...artifactSnapshot });
  history.runs.push({ ...history.runs[0]!, id: "run_2", input: "Next", input_message_id: "msg_next", output_message_id: null, created_at: "2026-08-29T00:01:00Z" });
  history.messages.push({ ...user, id: "msg_next", run_id: "run_2", sequence: 3, parts: [{ type: "text", text: "Next" }], created_at: "2026-08-29T00:01:00Z" });
  const turns = turnsFromThreadDetail(history);
  assert.deepEqual(turns[0]?.artifactReferences, [artifactSnapshot]);
  assert.deepEqual(turns[1]?.artifactReferences, []);
  (user.parts.at(-1) as ArtifactReferenceMessagePart).content = "Mutated after hydration";
  assert.equal(turns[0]?.artifactReferences?.[0]?.content, "Saved version two");
});

test("history restores artifact references even when the run list is paginated", () => {
  const history = structuredClone(detail);
  history.runs = [];
  history.messages.find((message) => message.role === "user")!.parts.push({ ...artifactSnapshot });
  assert.deepEqual(turnsFromThreadDetail(history)[0]?.artifactReferences, [artifactSnapshot]);
});

test("public search receipts stay with their turn and a full replay replaces its summary", () => {
  const history = structuredClone(detail);
  history.messages.find(message => message.role === "user")!.parts.push({ type: "web_query", query: "reading room hours" });
  const receipt: ExecutionEvent = {
    ...delta(3, ""), type: "tool.completed",
    payload: { tool: "web.search", source: "user_web_query", outcome: "results", result_count: 1, degraded: false },
  };
  history.web_lookup_events = [receipt, { ...receipt, run_id: "foreign" },
    { ...receipt, sequence: 4, payload: { ...receipt.payload, source: "another_source" } }];
  const [restored] = turnsFromThreadDetail(history);
  assert.equal(restored?.webQuery, "reading room hours");
  assert.deepEqual(restored?.events, [receipt]);
  const full = { ...receipt, payload: { ...receipt.payload, status: "succeeded" } };
  assert.deepEqual(turnsFromThreadDetail(history, [full])[0]?.events, [full]);
});

test("history distinguishes direct tool, task and embedded inputs from ordinary chat", () => {
  const history = structuredClone(detail);
  const user = history.messages.find(message => message.role === "user")!;
  assert.equal(turnsFromThreadDetail(history)[0].inputOrigin, undefined);
  for (const source of ["requested_tool", "embed"] as const) {
    user.parts = [{ type: "text", text: "Hello", source }];
    assert.equal(turnsFromThreadDetail(history)[0].inputOrigin, source);
  }
  user.parts = [{ type: "task_instruction", text: "Hello", task_id: "task", step_id: "step" }];
  assert.equal(turnsFromThreadDetail(history)[0].inputOrigin, "task_instruction");
});

test("a reply correction links only its matching saved assistant excerpt, including on refresh", () => {
  const history = structuredClone(detail);
  const user = history.messages.find(message => message.role === "user")!;
  const origin = { type: "reply_correction" as const, run_id: "earlier" };
  const quote = { type: "message_reference" as const, role: "assistant" as const, run_id: origin.run_id,
    thread_id: user.thread_id, thread_title: "Schedule", start: 5, end: 9, excerpt: "2 pm", created_at: user.created_at };
  const text = { type: "text" as const, text: "Move to 4 pm" };
  user.parts = [text, origin, quote];
  const turn = turnsFromThreadDetail(history)[0];
  assert.equal(turn.replyCorrectionRunId, origin.run_id);
  assert.equal(turn.questionRevision, undefined);
  assert.deepEqual(turn.messageReferences, [quote]);
  for (const parts of [[text, quote], [text, origin], [text, origin, origin, quote],
    [text, origin, { ...quote, role: "user" as const }], [text, origin, { ...quote, thread_id: "other" }],
    [text, origin, { ...quote, run_id: "different" }], [text, origin, quote, quote]]) {
    user.parts = parts;
    assert.equal(turnsFromThreadDetail(history)[0].replyCorrectionRunId, undefined);
  }
});

test("a terminal snapshot enables revision after resuming and retains the canonical origin", () => {
  const history = structuredClone(detail);
  const user = history.messages.find(message => message.role === "user")!;
  user.can_revise_question = false;
  user.parts.push({ type: "question_revision", run_id: "run_original", excerpt: "When does the reading room open?" });
  const run = history.runs[0]!;
  run.status = "running";
  let state = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed", detail: history, latestRunId: run.id, latestRunStatus: run.status,
  });
  assert.equal(state.turns[0]?.canReviseQuestion, false);
  state = threadSessionReducer(state, { type: "run.settled", runId: run.id, status: "completed", canReviseQuestion: true });
  assert.equal(state.turns[0]?.canReviseQuestion, true);
  assert.deepEqual(state.turns[0]?.questionRevision, { runId: "run_original", excerpt: "When does the reading room open?" });
  // A streaming terminal event has no independent eligibility decision.
  state = threadSessionReducer(state, { type: "run.settled", runId: run.id, status: "completed" });
  assert.equal(state.turns[0]?.canReviseQuestion, true);
  run.can_revise_question = true;
  assert.equal(turnsFromThreadDetail(history)[0]?.canReviseQuestion, true);
});

test("a passage follows its user turn through submission, acknowledgement and paginated history", () => {
  const saved: AttachmentPassageMessagePart = {
    type: "attachment_passage", attachment_id: "att_a", source_message_id: "msg_origin",
    start: 28, end: 34, sha256: "c".repeat(64), name: "日期.pdf", before: "说明。", match: "周五开放。", after: "",
    page_start: 3, page_end: 3,
  };
  const history = structuredClone(detail);
  const user = history.messages.find((message) => message.role === "user")!;
  user.parts.push(saved);
  const staged = { ...saved, before: "Earlier preview" };
  const turn = { ...optimisticTurn("run_1", "Where?", [], [], staged), runId: "run_1" };
  staged.match = "Later draft";
  assert.equal(turn.passageReference?.match, saved.match);
  const state = { ...initialThreadSessionState, thread: history.thread, turns: [turn] };
  const synced = threadSessionReducer(state, { type: "references.hydrated", threadId: history.thread.id, runId: "run_1", message: user });
  assert.deepEqual(synced.turns[0]?.passageReference, saved);
  assert.deepEqual(turnsFromThreadDetail(history)[0]?.passageReference, saved);
  history.runs = [];
  assert.deepEqual(turnsFromThreadDetail(history)[0]?.passageReference, saved);
});

const detail: ThreadDetail = {
  thread: {
    id: "thr_1",
    workspace_id: "ws_1",
    agent_id: "agt_1",
    agent_version_id: "av_1",
    title: "Persistent thread",
    context: {},
    created_at: "2026-08-29T00:00:00Z",
  },
  runs: [{
    id: "run_1",
    workspace_id: "ws_1",
    thread_id: "thr_1",
    agent_version_id: "av_1",
    input_message_id: "msg_user",
    output_message_id: "msg_agent",
    status: "completed",
    input: "Fallback input",
    created_at: "2026-08-29T00:00:01Z",
  }],
  messages: [
    {
      id: "msg_agent",
      workspace_id: "ws_1",
      thread_id: "thr_1",
      run_id: "run_1",
      agent_version_id: "av_1",
      sequence: 2,
      role: "assistant",
      status: "completed",
      parts: [{ type: "text", text: "Persisted response" }],
      created_at: "2026-08-29T00:00:03Z",
    },
    {
      id: "msg_user",
      workspace_id: "ws_1",
      thread_id: "thr_1",
      run_id: "run_1",
      agent_version_id: "av_1",
      sequence: 1,
      role: "user",
      status: "completed",
      parts: [
        { type: "text", text: "Persisted input" },
        { type: "attachment", attachment_id: "att_1", kind: "image", name: "map.png", media_type: "image/png", size_bytes: 4_096 },
      ],
      created_at: "2026-08-29T00:00:01Z",
    },
  ],
};

test("an action can quote only the verified user message from its own Run", () => {
  const saved = detail.messages[1];
  const input = (change: Partial<typeof saved>) => turnsFromThreadDetail({
    ...detail, messages: [detail.messages[0], { ...saved, ...change }],
  })[0].confirmedInput;
  assert.equal(input({}), "Persisted input");
  for (const change of [
    { workspace_id: "other" }, { thread_id: "other" }, { run_id: "other" }, { id: "other" },
    { status: "failed" as const }, { role: "assistant" as const }, { parts: [] },
  ]) assert.equal(input(change), undefined);
  const state = { ...initialThreadSessionState, thread: detail.thread, turns: [optimisticTurn("draft", "Hello", [])] };
  const accepted = (change: Partial<typeof detail.runs[number]>) => threadSessionReducer(state, {
    type: "run.created", optimisticId: "draft", run: { ...detail.runs[0], input: "Hello", ...change },
  }).turns[0].confirmedInput;
  assert.equal(accepted({}), "Hello");
  assert.equal(accepted({ input: "Server changed this" }), undefined);
  assert.equal(accepted({ thread_id: "other" }), undefined);
  assert.equal(accepted({ workspace_id: "other" }), undefined);
  assert.equal(accepted({ input_message_id: undefined }), undefined);
});

test("answer sources use saved input quotes, never unsynced draft references", () => {
  const quote = {
    type: "message_reference" as const, run_id: "earlier", thread_id: "thr_1", role: "assistant" as const,
    start: 0, end: 2, excerpt: "检查", created_at: detail.messages[1].created_at, thread_title: "Planning",
  };
  const message = { ...detail.messages[1], parts: [quote] };
  const restored = (change: Partial<typeof message>) =>
    turnsFromThreadDetail({ ...detail, messages: [detail.messages[0], { ...message, ...change }] })[0];
  assert.equal(restored({}).hasSavedMessageReferences, true);
  assert.equal(restored({ id: "unrelated" }).hasSavedMessageReferences, undefined);
  assert.equal(restored({ workspace_id: "other" }).hasSavedMessageReferences, undefined);
  assert.equal(restored({ thread_id: "other" }).hasSavedMessageReferences, undefined);
  const turn = { ...optimisticTurn("pending", "Check", [], [], undefined, [], [quote]), runId: "run_1" };
  const state = threadSessionReducer({ ...initialThreadSessionState, thread: detail.thread, turns: [turn] },
    { type: "run.settled", runId: "run_1", status: "completed" });
  assert.equal(state.turns[0].hasSavedMessageReferences, undefined);
  const action = { type: "references.hydrated" as const, threadId: "thr_1", runId: "run_1", message };
  assert.equal(threadSessionReducer(state, { ...action, message: { ...message, workspace_id: "other" } }), state);
  assert.equal(threadSessionReducer(state, action).turns[0].hasSavedMessageReferences, true);
});

test("only the same thread's completed output identifies the quoted task step", () => {
  const origin = { task_id: "tsk", step_id: "step", ordinal: 1, title: "Review" };
  const message = { ...detail.messages[0], task_step: origin };
  const lookup = (change: Partial<typeof message>) =>
    turnsFromThreadDetail({ ...detail, messages: [{ ...message, ...change }] })[0].taskStep;
  assert.deepEqual(lookup({}), origin);
  assert.equal(lookup({ id: "another-output" }), undefined);
  assert.equal(lookup({ role: "user" }), undefined);
  assert.equal(lookup({ workspace_id: "ws_other" }), undefined);
  assert.equal(lookup({ thread_id: "thr_other" }), undefined);
  assert.equal(lookup({ status: "failed" }), undefined);
});

test("stop waits for server confirmation, preserves partial content, and survives reload", () => {
  const run = { ...detail.runs[0], status: "running" as const };
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail: { ...detail, runs: [run] }, latestRunId: run.id, latestRunStatus: "running" });
  state = threadSessionReducer(state, { type: "stop.requested", runId: run.id });
  assert.equal(state.phase, "streaming");
  assert.equal(state.turns[0].status, "running");
  state = threadSessionReducer(state, { type: "stop.failed", runId: run.id });
  assert.equal(state.stop?.pending, false);
  assert.ok(state.stop?.error);
  const event: ExecutionEvent = { id: "cancel1", run_id: run.id, sequence: 9, timestamp: "2026-08-29T00:00:05Z", type: "run.cancel_requested", payload: { tool_in_flight: true } };
  state = threadSessionReducer(state, { type: "events.appended", runId: run.id, events: [event] });
  assert.equal(state.stop?.pending, true);
  assert.equal(state.phase, "streaming");
  state = threadSessionReducer(state, { type: "stop.disconnected", runId: run.id });
  assert.equal(state.stop?.pending, false);
  assert.equal(state.turns[0].status, "cancel_requested");
  assert.equal(state.activeRunId, run.id);
  assert.match(state.stop?.error ?? "", /Connection lost/);
  state = threadSessionReducer(state, { type: "events.appended", runId: run.id, events: [{ ...event, id: "cancel2", sequence: 10, type: "run.cancelled" }] });
  assert.equal(state.phase, "idle");
  assert.equal(state.activeRunId, null);
  assert.equal(state.turns[0].assistantText, "Persisted response");
  assert.equal(state.turns[0].status, "cancelled");
  assert.equal(threadSessionReducer(state, { type: "run.settled", runId: run.id, status: "running" }), state);
  const restored = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail: { ...detail, runs: [{ ...run, status: "cancelled" }] }, latestRunId: run.id, latestRunStatus: "cancelled" });
  assert.equal(restored.turns[0].status, "cancelled");
  assert.equal(restored.turns[0].assistantText, "Persisted response");
});

test("explicit follow-up waits for its own ready turn and rejects questions, approvals, failures, and replacements", () => {
  const run = { ...detail.runs[0], status: "running" as const };
  const state = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed", detail: { ...detail, runs: [run] }, latestRunId: run.id, latestRunStatus: run.status,
  });
  const check = (next: typeof state) => followupStopState(next, detail.thread.id, run.id);
  assert.equal(check(state), "running");
  const settle = (status: typeof detail.runs[number]["status"]) =>
    threadSessionReducer(state, { type: "run.settled", runId: run.id, status });
  assert.equal(check(settle("cancel_requested")), "running");
  const terminal = settle("cancelled");
  const question: ExecutionEvent = { id: "question", run_id: run.id, sequence: 7,
    timestamp: run.created_at, type: "input.required", payload: { input_id: "q", question: "Continue?" } };
  const approval: ExecutionEvent = { ...question, type: "approval.required", payload: { approval_id: "a" } };
  for (const event of [question, approval]) {
    assert.equal(check(threadSessionReducer(terminal, { type: "events.appended", runId: run.id, events: [event] })), "blocked");
  }
  for (const status of ["failed", "waiting_for_input", "waiting_for_approval"] as const) {
    assert.equal(check(settle(status)), "blocked");
  }
  for (const status of ["cancelled", "completed"] as const) {
    const terminal = settle(status);
    assert.equal(check(terminal), "ready");
    assert.equal(check({ ...terminal, phase: "loading" }), "blocked");
    assert.equal(check({ ...terminal, activeRunId: "new" }), "blocked");
    assert.equal(check({ ...terminal, turns: [...terminal.turns, optimisticTurn("new", "Next", [])] }), "blocked");
    assert.equal(followupStopState(terminal, "different-thread", run.id), "blocked");
  }
});

test("auto-send requires natural completion without a new human checkpoint, even within one SSE batch", () => {
  const run = { ...detail.runs[0], status: "running" as const };
  const streaming = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed", detail: { ...detail, runs: [run] }, latestRunId: run.id, latestRunStatus: run.status,
  });
  const check = (next: typeof streaming, since = 6) => afterReplyState(next, detail.thread.id, run.id, since);
  const settled = threadSessionReducer(streaming, { type: "run.settled", runId: run.id, status: "completed" });
  assert.equal(check(streaming), "running");
  assert.equal(check(settled), "ready");
  assert.equal(afterReplyState(settled, "another", run.id, 6), "blocked");
  assert.equal(afterReplyState(settled, detail.thread.id, "another", 6), "blocked");
  for (const status of ["cancel_requested", "cancelled", "failed", "waiting_for_input", "waiting_for_approval"] as const) {
    assert.equal(check(threadSessionReducer(streaming, { type: "run.settled", runId: run.id, status })), "blocked");
  }
  assert.equal(check(threadSessionReducer(streaming, { type: "stop.requested", runId: run.id })), "blocked");
  for (const type of ["input.required", "approval.required", "run.cancel_requested"] as const) {
    const event: ExecutionEvent = { id: "pause", run_id: run.id, sequence: 7, timestamp: run.created_at, type, payload: {} };
    const batch = threadSessionReducer(streaming, { type: "events.appended", runId: run.id, events: [
      event, { ...event, id: "done", type: "run.completed", sequence: 9 },
    ] });
    assert.equal(batch.phase, "idle");
    assert.equal(check(batch), "blocked");
  }
});

test("stop responses for a previous thread cannot change the current stop state", () => {
  assert.equal(threadSessionReducer(initialThreadSessionState, { type: "stop.failed", runId: "old" }), initialThreadSessionState);
  assert.equal(threadSessionReducer(initialThreadSessionState, { type: "stop.requested", runId: "old" }), initialThreadSessionState);
});

test("paged-out cancelled runs keep their receipt even with an empty assistant message", () => {
  const fallbackDetail: ThreadDetail = { ...detail, runs: [], messages: detail.messages.map((message) => message.role === "assistant"
    ? { ...message, status: "cancelled", parts: [{ type: "text", text: "" }] } : message) };
  const [turn] = turnsFromThreadDetail(fallbackDetail);
  assert.equal(turn.status, "cancelled");
  assert.equal(turn.assistantText, "");
  assert.equal(turn.events.length, 0);
  assert.equal(turn.input, "Persisted input");
});

test("materializes ordered conversation turns and attachment references", () => {
  const turns = turnsFromThreadDetail(detail);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.input, "Persisted input");
  assert.equal(turns[0]?.assistantText, "Persisted response");
  assert.deepEqual(turns[0]?.attachments, [{
    id: "att_1",
    kind: "image",
    name: "map.png",
    mediaType: "image/png",
    sizeBytes: 4_096,
  }]);
});

test("historical citation projection survives refresh without mixing Run-local source IDs or duplicating latest events", () => {
  const firstSource: ExecutionEvent = { id: "source-first", run_id: "run_1", sequence: 4, type: "citation.created", timestamp: "2026-08-29T00:00:03Z", payload: { citation_id: "s1", locator: "https://example.com/first" } };
  const latestSource: ExecutionEvent = { ...firstSource, id: "source-latest", run_id: "run_2", payload: { citation_id: "s1", locator: "https://example.com/latest" } };
  const historical: ThreadDetail = {
    ...detail,
    runs: [...detail.runs, { ...detail.runs[0]!, id: "run_2", input_message_id: undefined, output_message_id: undefined, created_at: "2026-08-29T00:01:00Z" }],
    citation_events: [latestSource, firstSource, { ...firstSource, run_id: "run_foreign" }, { ...firstSource, type: "message.delta", payload: { delta: "Must not replace an answer" } }],
  };
  const turns = turnsFromThreadDetail(historical, [latestSource]);
  assert.deepEqual(turns[0]?.events, [firstSource]);
  assert.deepEqual(turns[1]?.events, [latestSource]);
  assert.equal(turns[0]?.assistantText, "Persisted response");
  assert.equal(turns[0]?.events[0]?.payload.locator, "https://example.com/first");
  assert.equal(turns[1]?.events[0]?.payload.locator, "https://example.com/latest");
});

test("keeps optimistic turn identity while attaching a real run and deduplicates replayed events", () => {
  const optimistic = optimisticTurn("local_1", "Hello", []);
  let state = threadSessionReducer(initialThreadSessionState, { type: "turn.submitted", turn: optimistic });
  state = threadSessionReducer(state, { type: "run.created", optimisticId: "local_1", run: detail.runs[0]! });

  const delta: ExecutionEvent = {
    id: "evt_1",
    run_id: "run_1",
    sequence: 1,
    type: "message.delta",
    timestamp: "2026-08-29T00:00:04Z",
    payload: { delta: "Hello" },
  };
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta, delta] });
  assert.equal(state.turns[0]?.events.length, 1);
  assert.equal(state.turns[0]?.assistantText, "Hello");
  assert.equal(state.activeRunId, "run_1");
});

test("removes a rejected optimistic turn without destroying hydrated history", () => {
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  state = threadSessionReducer(state, {
    type: "turn.submitted",
    turn: optimisticTurn("local_failed", "Retry me", []),
  });
  state = threadSessionReducer(state, { type: "turn.failed", optimisticId: "local_failed", message: "offline" });
  assert.deepEqual(state.turns.map((turn) => turn.id), ["run_1"]);
  assert.equal(state.error, "offline");
});

test("hydrates an in-flight run as blocked and keeps waiting approval distinct from streaming", () => {
  const runningDetail: ThreadDetail = {
    ...detail,
    runs: [{ ...detail.runs[0]!, status: "running" }],
  };
  let state = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed",
    detail: runningDetail,
    latestRunId: "run_1",
    latestRunStatus: "running",
  });
  assert.equal(state.phase, "streaming");
  assert.equal(state.activeRunId, "run_1");

  state = threadSessionReducer(state, {
    type: "run.settled",
    runId: "run_1",
    status: "waiting_for_approval",
  });
  assert.equal(state.phase, "waiting_for_approval");
  assert.equal(state.activeRunId, "run_1");
});

test("an old stream settling cannot release the currently active run", () => {
  const currentRun = { ...detail.runs[0]!, id: "run_current", status: "running" as const };
  let state = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed",
    detail: { ...detail, runs: [currentRun] },
    latestRunId: currentRun.id,
    latestRunStatus: "running",
  });
  state = threadSessionReducer(state, {
    type: "run.settled",
    runId: "run_previous",
    status: "completed",
  });
  assert.equal(state.phase, "streaming");
  assert.equal(state.activeRunId, currentRun.id);
});

test("switching threads clears the previous timeline while the requested history loads", () => {
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  state = threadSessionReducer(state, { type: "hydrate.started", threadId: "thr_2" });
  assert.equal(state.phase, "loading");
  assert.equal(state.thread, null);
  assert.deepEqual(state.turns, []);
});

function delta(sequence: number, text: string): ExecutionEvent {
  return {
    id: `evt_${sequence}`, run_id: "run_1", sequence,
    type: "message.delta", timestamp: "2026-08-29T00:00:04Z",
    payload: { delta: text },
  };
}

test("ordered streaming only projects new delta payloads and preserves untouched turns", () => {
  let reads = 0;
  const first = delta(1, "Hello");
  Object.defineProperty(first.payload, "delta", { get: () => { reads += 1; return "Hello"; } });
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  state = threadSessionReducer(state, { type: "turn.submitted", turn: optimisticTurn("other", "Next", []) });
  const untouched = state.turns[1];
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [first] });
  const previous = state;
  const readsBefore = reads;
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(2, " world")] });
  assert.equal(state.turns[0]?.assistantText, "Hello world");
  assert.equal(previous.turns[0]?.assistantText, "Hello");
  assert.equal(previous.turns[0]?.events.length, 1);
  assert.equal(state.turns[1], untouched);
  assert.equal(reads, readsBefore, "historical answer deltas should not be projected again");
});

test("empty, foreign and identical replay batches retain the entire session identity", () => {
  const first = delta(1, "Hello");
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [first] });
  for (const events of [[], [first], [{ ...first, run_id: "foreign" }]]) {
    assert.equal(threadSessionReducer(state, { type: "events.appended", runId: "run_1", events }), state);
  }
  assert.equal(threadSessionReducer(state, { type: "events.appended", runId: "missing", events: [first] }), state);
});

test("out-of-order replay and corrections retain sequence ordering and last-write-wins behavior", () => {
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(3, "C"), delta(1, "A")] });
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(2, "B"), delta(1, "Corrected")] });
  assert.equal(state.turns[0]?.assistantText, "CorrectedBC");
  assert.deepEqual(state.turns[0]?.events.map((event) => event.sequence), [1, 2, 3]);
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(4, "D"), delta(4, "Latest")] });
  assert.equal(state.turns[0]?.assistantText, "CorrectedBCLatest");
});

test("non-answer events preserve hydrated text until the first answer delta", () => {
  let state = threadSessionReducer(initialThreadSessionState, { type: "hydrate.completed", detail });
  const reasoning: ExecutionEvent = { ...delta(1, "Thinking"), type: "reasoning.delta" };
  const tool: ExecutionEvent = { ...delta(2, ""), type: "tool.requested", payload: { tool: "search", arguments: { query: "test" } } };
  const citation: ExecutionEvent = { ...delta(3, ""), type: "citation.created", payload: { citation_id: "s1", locator: "https://example.com" } };
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [reasoning, tool, citation] });
  assert.equal(state.turns[0]?.assistantText, "Persisted response");
  assert.deepEqual(state.turns[0]?.events, [reasoning, tool, citation]);
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(4, "New response")] });
  assert.equal(state.turns[0]?.assistantText, "New response");
});

test("same-thread history refresh retains streamed output and a newer terminal receipt", () => {
  const action = { type: "hydrate.completed" as const, detail, latestRunId: "run_1", latestRunStatus: "running" as const };
  let state = threadSessionReducer(initialThreadSessionState, action);
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(20, "Recovered text.")] });
  state = threadSessionReducer(state, { type: "run.settled", runId: "run_1", status: "completed" });
  state = threadSessionReducer(state, action);
  assert.equal(state.turns.find(turn => turn.runId === "run_1")?.assistantText, "Recovered text.");
  assert.equal(state.turns.find(turn => turn.runId === "run_1")?.status, "completed");
  assert.equal(state.activeRunId, null);
});

test("replaying from zero never shortens the saved assistant message as the cursor catches up", () => {
  let state = threadSessionReducer(initialThreadSessionState, {
    type: "hydrate.completed", detail, latestRunId: "run_1", latestRunStatus: "running",
    latestRunEvents: [delta(1, "Per")],
  });
  assert.equal(state.turns[0]?.assistantText, "Persisted response");
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(2, "sisted")] });
  assert.equal(state.turns[0]?.assistantText, "Persisted response");
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(3, " response!")] });
  assert.equal(state.turns[0]?.assistantText, "Persisted response!");
  state = threadSessionReducer(state, { type: "events.appended", runId: "run_1", events: [delta(3, "")] });
  assert.equal(state.turns[0]?.assistantText, "Persisted");
});

test("refreshing the open conversation keeps the active run and a confirmed stop", () => {
  const runningDetail = { ...detail, runs: detail.runs.map(run => ({ ...run, status: "running" as const })) };
  const action = { type: "hydrate.completed" as const, detail: runningDetail, latestRunId: "run_1", latestRunStatus: "running" as const };
  let state = threadSessionReducer(initialThreadSessionState, action);
  state = threadSessionReducer(state, { type: "run.settled", runId: "run_1", status: "cancel_requested" });
  state = threadSessionReducer(state, { type: "hydrate.started", threadId: detail.thread.id });
  assert.equal(state.activeRunId, "run_1");
  assert.equal(state.phase, "streaming");
  state = threadSessionReducer(state, { type: "hydrate.failed", message: "offline" });
  assert.equal(state.phase, "streaming");
  state = threadSessionReducer(state, action);
  assert.equal(state.turns[0]?.status, "cancel_requested");
  assert.equal(state.stop?.pending, true);
});

test("failed historical turns recover compact failure reasons only for their own run", () => {
  const history = structuredClone(detail);
  history.runs[0]!.status = "failed";
  history.runs.push({ ...history.runs[0]!, id: "run_2", status: "completed", created_at: "2026-08-29T00:01:00Z" });
  const failure: ExecutionEvent = { ...delta(7, ""), type: "run.failed", payload: { code: "provider_output_limit" } };
  history.failure_events = [failure, { ...failure, run_id: "run_2" }, { ...failure, run_id: "elsewhere" }];
  const [older, newer] = turnsFromThreadDetail(history);
  assert.deepEqual(older?.events, [failure]);
  assert.deepEqual(newer?.events, []);
  delete history.failure_events;
  assert.equal(turnsFromThreadDetail(history)[0]?.status, "failed");
  assert.deepEqual(turnsFromThreadDetail(history)[0]?.events, []);
});

test("reply downloads require a saved nonempty terminal answer, including after reopening", () => {
  const [turn] = turnsFromThreadDetail(detail);
  assert.equal(savedReplyKind(turn!), "complete");
  const history = structuredClone(detail);
  const assistant = history.messages.find(message => message.role === "assistant")!;
  for (const status of ["cancelled", "failed"] as const) {
    assistant.status = status;
    history.runs[0]!.status = status;
    assert.equal(savedReplyKind(turnsFromThreadDetail(history)[0]!), "incomplete");
  }
  const receipt: ExecutionEvent = { ...delta(2, ""), type: "run.failed", payload: { output_message_id: assistant.id } };
  assistant.parts = [];
  assert.equal(savedReplyKind(turnsFromThreadDetail(history, [delta(1, "Unsaved delta"), receipt])[0]!), undefined);
  history.messages = history.messages.filter(message => message.role !== "assistant");
  const replay = turnsFromThreadDetail(history, [delta(1, "Live partial")])[0]!;
  assert.equal(savedReplyKind(replay), undefined);
  assert.equal(savedReplyKind({ ...replay, events: [receipt] }), "incomplete");
  assert.equal(savedReplyKind({ ...replay, events: [{ ...receipt, run_id: "another" }] }), undefined);
  assert.equal(savedReplyKind({ ...turn!, optimistic: true }), undefined);
  assert.equal(savedReplyKind({ ...turn!, status: "running" }), undefined);
  assert.equal(savedReplyKind({ ...turn!, assistantText: "  " }), undefined);
});

test("branch eligibility follows the saved run across hydration and final reconciliation", () => {
  const history = structuredClone(detail);
  const run = history.runs[0]!;
  const independent = turnsFromThreadDetail(history);
  assert.equal(independent[0]?.canBranch, false);

  run.can_branch = true;
  const turns = turnsFromThreadDetail(history);
  assert.equal(turns[0]?.canBranch, true);
  const settled = threadSessionReducer({ ...initialThreadSessionState, turns: independent }, {
    type: "run.settled", runId: run.id, status: "completed", canBranch: true,
  });
  assert.equal(settled.turns[0]?.canBranch, true);

  history.runs = [];
  assert.equal(turnsFromThreadDetail(history)[0]?.canBranch, undefined);
  history.messages = history.messages.filter(message => message.role === "user");
  assert.equal(turnsFromThreadDetail(history)[0]?.canBranch, undefined);
});

test("compact adjustment history restores old replies without replacing or duplicating full run events", () => {
  const receipt: ExecutionEvent = { id: "ctx", type: "context.assembled", run_id: "run_1", sequence: 3,
    timestamp: "2026-08-29T00:00:02Z", payload: { approval_corrections: [
      { run_id: "earlier", approval_id: "a", event_id: "decision" },
    ] } };
  const history: ThreadDetail = { ...detail, correction_context_events: [
    receipt, { ...receipt, run_id: "unknown" }, { ...receipt, type: "tool.completed", sequence: 4 },
  ] };
  const full = { ...receipt, payload: { ...receipt.payload, entries: [] } };
  assert.deepEqual(turnsFromThreadDetail(history, [full])[0].events, [full]);
  history.runs = [...history.runs, { ...history.runs[0], id: "later", created_at: "2026-08-29T00:00:10Z" }];
  const restored = turnsFromThreadDetail(history);
  assert.deepEqual(restored[0].events, [receipt]);
  assert.deepEqual(restored[1].events, []);
});

test("a rejected answer stays out of the public transcript until accepted", () => {
  const state = { ...initialThreadSessionState, thread: detail.thread, turns: turnsFromThreadDetail(detail) };
  const pending = threadSessionReducer(state, { type: "answer.sending" });
  assert.equal(pending.phase, "submitting");
  assert.equal(pending.turns, state.turns);
  assert.deepEqual(threadSessionReducer(pending, { type: "answer.rejected" }), state);
});

test("an answer update is restored only once alongside the accepted user text", () => {
  const history = structuredClone(detail);
  const message = history.messages.find(item => item.role === "user")!;
  const update = { type: "answer_update" as const, run_id: "src", input_id: "q", event_id: "e", question: "Who?" };
  message.parts = [{ type: "text", text: "The team" }, update];
  const [turn] = turnsFromThreadDetail(history);
  assert.deepEqual(turn.answerUpdate, update);
  assert.equal(turn.confirmedInput, "The team");
  message.parts.push(update);
  assert.equal(turnsFromThreadDetail(history)[0].answerUpdate, undefined);
});
