import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionEvent, TaskApproval } from "@alcuin/contracts";
import { approvalDraftKey, createApprovalDrafts, reasonLimit } from "./approval-draft.ts";
import { actionFields, approvalParameterHint, approvalPreviewTitle, approvalRecords, argumentFields, correctionPointers, correctionRecord, taskApprovalRecord } from "./approval-model.ts";

const event = (sequence: number, type: string, payload: Record<string, unknown>): ExecutionEvent => ({ id: `e${sequence}`, run_id: "run1", sequence, type, payload, timestamp: "2026-09-22T01:00:00Z" });
const required = event(1, "approval.required", { approval_id: "a1", tool: "records.update", call_id: "call1", arguments: { record_id: "R-1", status: "ready" } });
const decided = event(2, "approval.decided", { approval_id: "a1", decision: "approved", note: "Reviewed with the owner" });

test("approval and execution are distinct; the result must match the call", () => {
  assert.equal(approvalRecords([required], "waiting_for_approval")[0].state, "pending");
  assert.equal(approvalRecords([required, decided], "running")[0].state, "approved");
  const wrong = event(3, "tool.completed", { tool: "records.update", call_id: "different", status: "succeeded" });
  assert.equal(approvalRecords([required, decided, wrong], "running")[0].state, "approved");
  const failed = event(4, "tool.completed", { call_id: "call1", status: "failed" });
  const record = approvalRecords([failed, required, decided], "failed")[0];
  assert.equal(record.state, "failed");
  assert.equal(record.decision, "approved");
  assert.equal(record.note, "Reviewed with the owner");
});

test("completed Runs and missing receipts cannot be presented as approval success", () => {
  assert.equal(approvalRecords([required], "cancel_requested")[0].state, "unavailable");
  assert.equal(approvalRecords([required, decided], "cancelled")[0].state, "unavailable");
  assert.equal(approvalRecords([required], "failed")[0].state, "unavailable");
  assert.equal(approvalRecords([required, decided], "completed")[0].state, "unavailable");
  const done = event(3, "tool.completed", { call_id: "call1", status: "succeeded" });
  assert.equal(approvalRecords([required, decided, done], "completed")[0].state, "succeeded");
});

test("denial remains visible after completion, and unrelated decisions are ignored", () => {
  const denial = event(2, "approval.decided", { approval_id: "a1", decision: "denied", note: "Wrong record" });
  const unrelated = event(3, "approval.decided", { approval_id: "unknown", decision: "approved" });
  const records = approvalRecords([required, denial, unrelated], "completed");
  assert.equal(records.length, 1);
  assert.equal(records[0].state, "denied");
  assert.equal(records[0].note, "Wrong record");
});

test("legacy Run receipts are useful without inventing a decision or identity", () => {
  const done = event(3, "tool.completed", { call_id: "call1", status: "succeeded" });
  const record = approvalRecords([required, done], "completed")[0];
  assert.equal(record.state, "succeeded");
  assert.equal(record.decision, undefined);
});

test("argument fields preserve content, including nested values and newlines", () => {
  assert.deepEqual(argumentFields({ record_id: "a\nb", details: { target: "x" }, enabled: false }), [
    { label: "record id", value: "a\nb" }, { label: "details", value: '{"target":"x"}' }, { label: "enabled", value: "false" },
  ]);
});

test("action previews retain custom titles and turn provider identifiers into readable actions", () => {
  assert.equal(approvalPreviewTitle("Send the monthly report", "mail/send_report"), "Send the monthly report");
  assert.equal(approvalPreviewTitle("Approve extension action", "mail/send_monthlyReport"), "Send monthly Report");
  assert.equal(approvalPreviewTitle("Approve tool execution", ""), undefined);
});

test("task approval distinguishes hidden parameters, missing previews and known empty calls", () => {
  for (const locale of ["zh", "en"] as const) {
    const hints = [approvalParameterHint(true, 1, locale), approvalParameterHint(true, 0, locale), approvalParameterHint(false, 0, locale)];
    assert.ok(hints.every(Boolean));
    assert.equal(new Set(hints).size, 3);
    assert.equal(approvalParameterHint(false, 2, locale), undefined);
    assert.equal(approvalParameterHint(undefined, 0, locale), undefined);
  }
});


test("a receipt with a reused call ID identifies the exact permission", () => {
  const other = event(2, "approval.required", { ...required.payload, approval_id: "a2" });
  const approved = event(3, "approval.decided", { approval_id: "a2", decision: "approved" });
  const receipt = event(4, "tool.completed", { tool: "records.update", call_id: "call1", status: "succeeded" });
  const states = (result: ExecutionEvent) => approvalRecords([required, other, approved, result], "running").map(item => item.state);
  assert.deepEqual(states(receipt), ["pending", "approved"]);
  assert.deepEqual(states({ ...receipt, payload: { ...receipt.payload, approval_id: "a2" } }), ["pending", "succeeded"]);
  assert.deepEqual(states({ ...receipt, payload: { ...receipt.payload, approval_id: "wrong" } }), ["pending", "approved"]);
});

test("only the bounded projection is shown, and labels never substitute values", () => {
  const unsafe = { ...required.payload, arguments: { body: "private", overwrite: true } };
  const projected = (extra: object) => approvalRecords([event(1, "approval.required", {
    ...unsafe, ...extra,
  })], "waiting_for_approval")[0];
  assert.deepEqual(projected({}).arguments, {});
  assert.equal(projected({}).partial, true);
  const record = projected({
    display_arguments: { status: "ready", nested: { raw: "private" } },
    arguments_partial: false, approval_labels: { zh: { fields: { status: "目标状态" } } },
  });
  assert.deepEqual(record.arguments, { status: "ready" });
  assert.equal(record.partial, true);
  assert.deepEqual(argumentFields(record.arguments, record.labels?.zh?.fields), [{ label: "目标状态", value: "ready" }]);
  assert.equal(projected({ display_arguments: {}, arguments_partial: false }).partial, false);
  assert.equal(projected({ source: "extension.ui_block" }).source, "form");
  assert.equal(projected({ task_id: "task" }).source, "task");
  const task = taskApprovalRecord({ ...unsafe, id: "approval", state: "pending" } as unknown as TaskApproval);
  assert.deepEqual(task.arguments, {});
  assert.equal(task.partial, true);
});

test("timestamps belong to the same request, decision, and unique execution receipt", () => {
  const at = "2026-09-22T01:00:01Z";
  const permission = event(3, "approval.decided", { ...decided.payload, decided_at: at });
  const receipt = { ...event(4, "tool.completed", {
    tool: "records.update", call_id: "call1", approval_id: "a1", status: "succeeded",
  }), timestamp: "2026-09-22T01:00:02Z" };
  const read = (...events: ExecutionEvent[]) => approvalRecords([required, permission, ...events], "completed")[0];
  const verified = read(receipt);
  assert.equal(verified.requestedAt, required.timestamp);
  assert.equal(verified.decidedAt, at);
  assert.equal(verified.completedAt, receipt.timestamp);
  for (const unrelated of [
    { ...receipt, run_id: "other" }, { ...receipt, sequence: 2 },
    { ...receipt, payload: { ...receipt.payload, tool: "other" } },
    { ...receipt, payload: { ...receipt.payload, approval_id: "other" } },
  ]) {
    assert.equal(read(unrelated).completedAt, undefined);
    assert.equal(read(unrelated).state, "unavailable");
  }
  const duplicate = { ...receipt, id: "later", sequence: 5 };
  assert.equal(read(receipt, duplicate).completedAt, undefined);
  assert.equal(read(receipt, duplicate).state, "unavailable");
  const denied = event(2, "approval.decided", { approval_id: "a1", decision: "denied" });
  const rejection = approvalRecords([required, denied, receipt], "completed")[0];
  assert.equal(rejection.state, "denied");
  assert.equal(rejection.completedAt, undefined);
});

test("an unsent approval reason follows only its exact workspace, chat, run and permission", () => {
  const drafts = createApprovalDrafts();
  const key = approvalDraftKey("ws", "thread", "run", "approval");
  drafts.write(key, "  Check the owner\nfirst ");
  assert.equal(drafts.hasDraft(key), true);
  assert.equal(drafts.hasDraft(null), false);
  assert.equal(drafts.read(approvalDraftKey("ws", "thread", "run", "approval")), "  Check the owner\nfirst ");
  for (const other of [
    approvalDraftKey("other", "thread", "run", "approval"),
    approvalDraftKey("ws", "other", "run", "approval"),
    approvalDraftKey("ws", "thread", "other", "approval"),
    approvalDraftKey("ws", "thread", "run", "other"),
  ]) {
    assert.equal(drafts.read(other), "");
    assert.equal(drafts.hasDraft(other), false);
  }
  drafts.write(key, " \n");
  assert.equal(drafts.hasDraft(key), false);
  assert.equal(approvalDraftKey("ws", null, "run", "approval"), null);
  drafts.write(null, "unscoped");
  assert.equal(drafts.read(null), "");
  assert.equal(createApprovalDrafts().read(key), "");
});

test("clearing a decided approval also updates a reopened editor and preserves other reasons", () => {
  const drafts = createApprovalDrafts();
  const key = approvalDraftKey("ws", "thread", "run", "approval");
  const other = approvalDraftKey("ws", "thread", "run", "other");
  drafts.write(key, "Review this");
  drafts.write(other, "Check that");
  const updates: string[] = [];
  const unsubscribe = drafts.subscribe(() => updates.push(drafts.read(key)));
  drafts.clear(key);
  drafts.clear(key);
  unsubscribe();
  assert.deepEqual(updates, [""]);
  assert.equal(drafts.read(key), "");
  assert.equal(drafts.read(other), "Check that");
  drafts.write(other, "");
  assert.equal(drafts.read(other), "");
});

test("approval draft retention bounds both reason length and the number of requests", () => {
  const drafts = createApprovalDrafts();
  const key = (n: number) => approvalDraftKey("ws", "thread", "run", String(n));
  for (let n = 0; n < 32; n++) drafts.write(key(n), "draft");
  drafts.write(key(0), "a".repeat(reasonLimit + 1));
  drafts.write(key(32), "new");
  assert.equal(drafts.read(key(0)).length, reasonLimit);
  assert.equal(drafts.read(key(1)), "");
  assert.equal(drafts.read(key(32)), "new");
});

test("a new proposal compares only a linked denial from this run and tool", () => {
  const first = event(1, "approval.required", { ...required.payload, can_correct: true,
    display_arguments: { id: "R-1", amount: 0, old: "A" }, arguments_partial: false });
  const denial = event(2, "approval.decided", { approval_id: "a1", decision: "denied", correction: "Use R-2", note: "For review" });
  const next = event(4, "approval.required", { ...required.payload, approval_id: "a2", corrected_from_approval_id: "a1",
    display_arguments: { id: "R-2", amount: 0, active: false }, arguments_partial: false });
  const [original, proposal] = approvalRecords([next, denial, first], "waiting_for_approval");
  assert.equal(original.correction, "Use R-2");
  assert.equal(original.note, "For review");
  assert.equal(proposal.state, "pending");
  assert.equal(proposal.revision?.instruction, "Use R-2");
  assert.deepEqual(actionFields(proposal, "en"), [
    { key: "id", label: "id", value: "R-2", before: "R-1", change: "changed" },
    { key: "amount", label: "amount", value: "0" },
    { key: "active", label: "active", value: "false", change: "added" },
    { key: "old", label: "old", before: "A", change: "removed" },
  ]);
  const from = (other: ExecutionEvent) => approvalRecords([first, denial, other], "waiting_for_approval")[1].revision;
  assert.equal(from({ ...next, run_id: "elsewhere" }), undefined);
  for (const patch of [{ tool: "another" }, { corrected_from_approval_id: null }, { task_id: "t" },
    { source: "extension.ui_block" }, { corrected_from_approval_id: "a3" }]) {
    assert.equal(from({ ...next, payload: { ...next.payload, ...patch } }), undefined);
  }
  assert.equal(approvalRecords([first, denial, event(3, "approval.required", { approval_id: "intervening" }),
    next], "waiting_for_approval")[2].revision, undefined);
  assert.equal(approvalRecords([first, { ...denial, sequence: 5 }, next], "waiting_for_approval")[1].revision, undefined);
  assert.equal(approvalRecords([first, { ...decided, payload: { ...decided.payload, correction: "bad" } },
    next], "waiting_for_approval")[1].revision, undefined);
});

test("partial previews compare known values only and never guess additions or removals", () => {
  const first = event(1, "approval.required", { ...required.payload, can_correct: true, display_arguments: { id: "A", name: "old" } });
  const decision = event(2, "approval.decided", { approval_id: "a1", decision: "denied", correction: "Change target" });
  const next = event(3, "approval.required", { ...required.payload, approval_id: "a2", corrected_from_approval_id: "a1",
    display_arguments: { id: "B", status: "verified" }, arguments_partial: false });
  const proposal = approvalRecords([first, decision, next], "waiting_for_approval")[1];
  assert.equal(proposal.revision?.partial, true);
  assert.deepEqual(actionFields(proposal, "en"), [
    { key: "id", label: "id", value: "B", before: "A", change: "changed" },
    { key: "status", label: "status", value: "verified" },
  ]);
  assert.equal(approvalRecords([first], "waiting_for_approval")[0].canCorrect, true);
  for (const patch of [{ task_id: "t" }, { source: "extension.ui_block" }, { can_correct: "yes" }]) {
    const record = approvalRecords([{ ...first, payload: { ...first.payload, ...patch } }], "waiting_for_approval")[0];
    assert.equal(record.canCorrect, undefined);
  }
});

test("a context reference must identify the exact earlier refusal, never supply its own text", () => {
  const request = { ...required, payload: { ...required.payload, can_correct: true } };
  const denial = event(2, "approval.decided", { approval_id: "a1", tool: "records.update", call_id: "call1",
    decision: "denied", correction: "Use the second record." });
  const ref = { run_id: request.run_id, approval_id: "a1", event_id: denial.id };
  const receipt = { ...event(3, "context.assembled", { approval_corrections: [
    null, {}, { ...ref, run_id: "run2" }, ref, ref,
  ] }), run_id: "run2" };
  assert.deepEqual(correctionPointers(receipt), [ref]);
  assert.deepEqual(correctionPointers({ ...receipt, type: "tool.completed" }), []);
  assert.deepEqual(correctionPointers(undefined), []);
  assert.equal(correctionRecord(ref, [denial, request])?.correction, "Use the second record.");
  assert.equal(correctionRecord({ ...ref, event_id: "other" }, [request, denial]), undefined);
  for (const changed of [
    [request, denial, denial], [request, { ...denial, sequence: 0 }], [required, denial],
    [request, { ...denial, run_id: "run2" }], [denial], [request],
    ...[{ call_id: "another" }, { decision: "approved" }, { tool: "other" }, { correction: "" }, { task_id: "t" }]
      .map(extra => [request, { ...denial, payload: { ...denial.payload, ...extra } }]),
  ]) assert.equal(correctionRecord(ref, changed), undefined);
});

const firstRequest = event(1, "approval.required", { ...required.payload, can_correct: true });
const adjust = event(2, "approval.decided", {
  approval_id: "a1", tool: "records.update", call_id: "call1", decision: "denied", correction: "Change target",
});
const secondRequest = event(4, "approval.required", {
  ...firstRequest.payload, approval_id: "a2", call_id: "call2", corrected_from_approval_id: "a1",
});
const accept = event(5, "approval.decided", {
  approval_id: "a2", tool: "records.update", call_id: "call2", decision: "approved",
});
const result = event(6, "tool.completed", {
  approval_id: "a2", tool: "records.update", call_id: "call2", status: "succeeded",
});
const patchEvent = (item: ExecutionEvent, patch: object) => ({ ...item, payload: { ...item.payload, ...patch } });

test("each correction resolves to the same ordered, nonrecursive series of public previews", () => {
  const again = patchEvent(accept, { decision: "denied", correction: "Change status" });
  const third = event(7, "approval.required", { ...secondRequest.payload, approval_id: "a3", corrected_from_approval_id: "a2" });
  const events = [third, again, secondRequest, adjust, firstRequest];
  const records = approvalRecords(events, "waiting_for_approval");
  for (const record of records) {
    assert.deepEqual(record.series?.map(item => [item.id, item.state]), [["a1", "denied"], ["a2", "denied"], ["a3", "pending"]]);
    assert.ok(record.series?.every(item => !("series" in item)));
    assert.ok(!JSON.stringify(record.series).includes("R-1"));
  }
  for (const decision of [adjust, again]) {
    const original = correctionRecord({ run_id: "run1", approval_id: decision.payload.approval_id, event_id: decision.id }, events);
    assert.equal(original?.id, decision.payload.approval_id);
    assert.deepEqual(original?.series?.map(item => item.id), ["a1", "a2", "a3"]);
  }
  assert.equal(approvalRecords([firstRequest, adjust], "completed")[0].series, undefined);
});

test("missing, ambiguous, unrelated or out-of-order identities cannot establish a correction series", () => {
  const base = [firstRequest, adjust, secondRequest];
  for (const events of [
    [firstRequest, { ...adjust, id: firstRequest.id }, secondRequest],
    [required, adjust, secondRequest], [firstRequest, { ...adjust, sequence: 4 }, secondRequest],
    [firstRequest, adjust, { ...secondRequest, run_id: "other" }],
    [...base, firstRequest], [...base, adjust], [...base, secondRequest], [...base, accept, accept],
    [...base, event(3, "approval.required", {})],
    [...base, event(8, "approval.required", { ...secondRequest.payload, approval_id: "fork" })],
    [...base, patchEvent(accept, { call_id: "other" })],
    ...[{ tool: "other" }, { call_id: null }, { tool: undefined }, { correction: "  " }, { task_id: "task" },
      { decision: "approved" }, { approval_id: "other" }, { source: "extension.ui_block" }]
      .map(patch => [firstRequest, patchEvent(adjust, patch), secondRequest]),
    ...[{ tool: "other" }, { call_id: "" }, { approval_id: "a1" }, { corrected_from_approval_id: "missing" },
      { attempt_id: "attempt" }, { source: "extension.ui_block" }]
      .map(patch => [firstRequest, adjust, patchEvent(secondRequest, patch)]),
  ]) assert.ok(approvalRecords(events, "completed").every(record => !record.series));
});

test("a revised action needs a unique exact receipt after explicit approval, even for a unique call", () => {
  const read = (...tail: ExecutionEvent[]) => approvalRecords([firstRequest, adjust, secondRequest, ...tail], "completed")[1];
  for (const status of ["succeeded", "failed"]) {
    const record = read(accept, patchEvent(result, { status }));
    assert.equal(record.series?.[1].state, status);
    assert.equal(record?.completedAt, result.timestamp);
  }
  for (const tail of [
    [result], [accept], [accept, { ...result, sequence: 3 }], [accept, result, result],
    [accept, result, patchEvent(result, { status: "failed" })], [accept, { ...result, run_id: "other" }],
    ...[{ approval_id: undefined }, { approval_id: "a1" }, { tool: "other" }, { call_id: "call1" },
      { status: "unknown" }].map(patch => [accept, patchEvent(result, patch)]),
  ]) {
    assert.equal(read(...tail)?.state, "unavailable");
    assert.equal(read(...tail)?.completedAt, undefined);
  }
  const refused = read(patchEvent(accept, { decision: "denied" }), result);
  assert.equal(refused.series, undefined);
  assert.equal(refused.state, "denied");
  assert.equal(refused?.completedAt, undefined);
});

test("approval order bounds receipts and explicit approval IDs disambiguate reused calls", () => {
  const refusal = event(3, "tool.completed", { tool: "records.update", approval_id: "a1", call_id: "call1", status: "denied" });
  const base = [firstRequest, adjust, secondRequest, accept];
  const later = event(7, "approval.required", { ...required.payload, approval_id: "a3" });
  for (const events of [
    [...base, event(3, "approval.decided", { approval_id: "other", decision: "denied" })],
    [...base, patchEvent(refusal, { status: "succeeded" })],
    [...base, later, event(8, "tool.completed", result.payload)],
    [...base, result, event(9, "tool.completed", result.payload)],
  ]) {
    const records = approvalRecords(events, "completed");
    assert.equal(records[0].series, undefined);
    assert.equal(records[0].state, "denied");
    assert.equal(records[1].completedAt, undefined);
  }
  const reused = [firstRequest, adjust, refusal, ...[secondRequest, accept, result].map(item => patchEvent(item, { call_id: "call1" })), later];
  assert.deepEqual(approvalRecords(reused, "completed")[0].series?.map(item => item.state), ["denied", "succeeded"]);
});
