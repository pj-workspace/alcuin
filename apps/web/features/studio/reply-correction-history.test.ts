import assert from "node:assert/strict";
import test from "node:test";
import { checkedCorrections, correctionPair, verifiedCorrectionQuote } from "./cross-chat-correction.ts";
import type { ExecutionEvent, MessageReferencePart } from "@alcuin/contracts";
import { buildReplyCorrectionHistory, createHistorySelector, exactReplacement, suggestedQuote, sentCitationQuote } from "./reply-correction-history.ts";
import type { ConversationTurn } from "./thread-session-reducer.ts";

const createdAt = "2026-12-12T12:00:00Z";
function reply(id: string): ConversationTurn {
  return { id, runId: id, input: "请说明", attachments: [], events: [], status: "completed", createdAt,
    optimistic: false, assistantText: "🚀旧版，旧版。", hasSavedReply: true };
}

function quote(runId: string, start = 4, end = 6): MessageReferencePart {
  return { type: "message_reference", role: "assistant", thread_id: "t", thread_title: "讨论",
    run_id: runId, start, end, excerpt: Array.from(reply(runId).assistantText).slice(start, end).join(""),
    created_at: createdAt };
}

function correction(id: string, parent: string, part = quote(parent)): ConversationTurn {
  return { ...reply(id), input: "改为新版", replyCorrectionRunId: parent, hasSavedMessageReferences: true,
    messageReferences: [part] };
}

const root = reply("root");
const edit = correction("a", "root");

test("inline changes require exact unchanged surroundings, including repeated text", () => {
  const change = (text: string) => exactReplacement({
    original: root, reference: quote("root"), revised: { ...edit, assistantText: text }, depth: 1,
  });
  assert.equal(change("🚀旧版，新文案。"), "新文案");
  for (const text of ["🚀新版，旧版。", "🚀旧版，新版！", "🚀旧版，旧版。", "🚀旧版，。", "🚀旧版，[[cite:x]]。"]) {
    assert.equal(change(text), undefined);
  }
});

test("suggest only unambiguous replacements, preserving the surrounding quoted words and Unicode offsets", () => {
  const record = {
    original: root, reference: quote("root"), revised: { ...edit, assistantText: "🚀旧版，新📝版。" }, depth: 1,
  };
  assert.deepEqual(suggestedQuote(record, quote("root")), { start: 4, end: 7 });
  assert.deepEqual(suggestedQuote(record, quote("root", 1, 7)), { start: 1, end: 8 });
  assert.equal(suggestedQuote(record, quote("root", 4, 5)), undefined);
  assert.equal(suggestedQuote(record, quote("elsewhere")), undefined);
  assert.equal(suggestedQuote(record, { ...quote("root"), end: 1204 }), undefined);
});

test("streaming does not rebuild unrelated histories or delay a new saved correction", () => {
  const select = createHistorySelector();
  const running = { ...edit, status: "running" as const };
  const pending = select("t", [root, running]);
  assert.equal(pending?.count("root"), 0);
  assert.equal(select("t", [root, { ...running, assistantText: "partial" }]), pending);
  assert.equal(select("t", [root, edit])?.count("root"), 1);
  assert.equal(select("other", [root, edit])?.count("root"), 0);
  assert.equal(select(null, [root, edit]), null);
});

test("orders interleaved branches by timeline and measures depth from the requested reply", () => {
  const b = correction("b", "a");
  const c = correction("c", "root", quote("root", 0, 1));
  const d = correction("d", "b");
  const history = buildReplyCorrectionHistory("t", [root, edit, b, reply("other"), c, d]);
  assert.deepEqual(history.forReply("root").map(r => [r.original.id, r.revised.id, r.depth]), [
    ["root", "a", 1], ["a", "b", 2], ["root", "c", 1], ["b", "d", 3],
  ]);
  assert.deepEqual(history.forReply("a").map(r => r.depth), [1, 2]);
  assert.equal(history.count("root"), 4);
  assert.equal(history.count("a"), 2);
  assert.equal(history.count("other"), 0);
  assert.ok(history.links("root", "d"));
  assert.ok(history.links("a", "b"));
  assert.ok(!history.links("a", "c"));
  assert.ok(!history.links("root", "root"));
  assert.ok(!history.links("d", "root"));
  assert.deepEqual(history.forReply("other"), []);
  assert.deepEqual(history.forPassage(quote("root", 0, 7)).map(r => r.revised), [edit, c]);
});

test("matches only intersecting half-open code point ranges on the exact quoted reply", () => {
  const { forPassage } = buildReplyCorrectionHistory("t", [root, edit, correction("b", "a")]);
  for (const part of [quote("root", 1, 3), quote("root", 0, 4), quote("root", 6, 7), quote("other")]) {
    assert.deepEqual(forPassage(part), []);
  }
  for (const part of [quote("root", 0, 5), quote("root", 5, 7), quote("root", 4, 5), quote("root")]) {
    assert.deepEqual(forPassage(part), [{ original: root, revised: edit, reference: quote("root"), depth: 1 }]);
  }
});

test("rejects forged snapshots in both the history and the passage lookup", () => {
  const history = buildReplyCorrectionHistory("t", [root, edit]);
  for (const change of [{ thread_id: "elsewhere" }, { role: "user" as const }, { run_id: "elsewhere" },
    { start: -1 }, { start: 4.1 }, { end: 6.5 }, { end: 8, excerpt: "旧版。" }, { end: 4 },
    { excerpt: "新版" }, { excerpt: "" }, { start: 5, end: 7 }]) {
    const part = { ...quote("root"), ...change };
    assert.deepEqual(history.forPassage(part), []);
    assert.deepEqual(buildReplyCorrectionHistory("t", [root, correction("a", "root", part)]).forReply("root"), []);
  }
  for (const id of ["elsewhere", null, undefined, " "]) {
    assert.deepEqual(buildReplyCorrectionHistory(id, [root, edit]).forReply("root"), []);
  }
});

test("enforces the saved selection limit in code points", () => {
  const source = { ...root, assistantText: "🚀".repeat(1201) };
  for (const end of [1200, 1201]) {
    const part = { ...quote("root"), start: 0, end, excerpt: "🚀".repeat(end) };
    const history = buildReplyCorrectionHistory("t", [source, correction("a", "root", part)]);
    assert.equal(history.forReply("root").length, end === 1200 ? 1 : 0);
  }
});

test("fails closed on ambiguous run IDs, forward links, cycles and mixed actions", () => {
  for (const turns of [[root, edit, root], [root, edit, edit], [edit, root], [correction("root", "root")],
    [correction("root", "a"), edit], [root, { ...edit, replyCorrectionRunId: undefined }],
    [root, { ...edit, messageReferences: [quote("root"), quote("root")] }],
    [root, { ...edit, questionRevision: { runId: "root" } }], [root, { ...edit, webQuery: "search" }],
    [root, { ...edit, confirmedInput: "其他指令" }]]) {
    assert.deepEqual(buildReplyCorrectionHistory("t", turns).forReply("root"), []);
  }
});

test("requires both replies to be saved, ordinary and complete", () => {
  const changes: Partial<ConversationTurn>[] = [{ status: "running" }, { status: "failed" }, { status: "cancelled" },
    { optimistic: true }, { hasSavedReply: false }, { assistantText: " " }, { inputOrigin: "requested_tool" },
    { inputOrigin: "task_instruction" }, { inputOrigin: "embed" },
    { taskStep: { task_id: "task", step_id: "step", ordinal: 1, title: "检查" } }];
  for (const change of changes) {
    assert.deepEqual(buildReplyCorrectionHistory("t", [{ ...root, ...change }, edit]).forReply("root"), []);
    assert.deepEqual(buildReplyCorrectionHistory("t", [root, { ...edit, ...change }]).forReply("root"), []);
  }
});

test("includes the live reply once both the saved selection and terminal output are known", () => {
  const event = { id: "e", type: "run.completed", run_id: "a", sequence: 1, timestamp: createdAt,
    payload: { output_message_id: "answer" } };
  const live = { ...edit, hasSavedReply: undefined, events: [event] };
  for (const change of [{ hasSavedMessageReferences: undefined }, { events: [] }, { hasSavedReply: false },
    { events: [{ ...event, run_id: "other" }] }, { events: [{ ...event, payload: {} }] }]) {
    assert.deepEqual(buildReplyCorrectionHistory("t", [root, { ...live, ...change }]).forReply("root"), []);
  }
  assert.equal(buildReplyCorrectionHistory("t", [root, live]).forReply("root")[0]?.revised, live);
});

test("walks a deep history without recursion", () => {
  const turns = [reply("0")];
  for (let i = 1; i <= 12000; i++) turns.push(correction(String(i), String(i - 1)));
  assert.equal(buildReplyCorrectionHistory("t", turns).forReply("0").at(-1)?.depth, 12000);
});

test("external correction lookup is bound to one verified occurrence and rejects ambiguous results", () => {
  const part = quote("root");
  const hit = { run_id: "revised", start: 3, end: 5, created_at: createdAt, instruction: "只改第二处" };
  const valid = { reference: part, corrections: [hit] };
  assert.deepEqual(checkedCorrections(part, valid), [hit]);
  assert.deepEqual(checkedCorrections(part, { ...valid, corrections: [] }), []);
  for (const change of [{ thread_id: "other" }, { run_id: "other" }, { created_at: "stale" },
    { role: "user" as const }, { start: 1, end: 3 }, { excerpt: "新版" }]) {
    assert.equal(checkedCorrections(part, { ...valid, reference: { ...part, ...change } }), undefined);
  }
  for (const bad of [{ start: 1, end: 4 }, { start: 6, end: 7 }, { start: 4.1 }, { start: -1 },
    { end: 1220 }, { start: 5 }, { run_id: "root" }, { run_id: "" }, { created_at: "invalid" }, { instruction: " " }]) {
    assert.equal(checkedCorrections(part, { ...valid, corrections: [{ ...hit, ...bad }] }), undefined);
  }
  assert.equal(checkedCorrections(part, { ...valid, corrections: [hit, hit] }), undefined);
});

test("external comparison resolves the right source pair without inheriting unrelated events or questions", () => {
  const part = quote("root");
  const hit = { run_id: "revised", start: 4, end: 6, created_at: createdAt, instruction: "只改第二处" };
  const before = { thread_id: "t", run_id: "root", message_id: "a", text: root.assistantText };
  const after = { ...before, run_id: "revised", message_id: "b", text: "🚀旧版，新🌿版。" };
  const event = { type: "citation.created", run_id: "revised" } as ExecutionEvent;
  const pair = correctionPair(part, hit, before, after, [
    { ...event, run_id: "elsewhere" }, { ...event, type: "message.delta" }, event,
  ])!;
  assert.equal(pair.original.input, "");
  assert.equal(pair.revised.input, hit.instruction);
  assert.deepEqual(pair.original.events, []);
  assert.deepEqual(pair.revised.events, [event]);
  assert.deepEqual(suggestedQuote(pair, part), { start: 4, end: 7 });
  for (const bad of [{ thread_id: "other" }, { run_id: "root" }, { message_id: "a" }, { text: " " }]) {
    assert.equal(correctionPair(part, hit, before, { ...after, ...bad }, []), undefined);
  }
  assert.equal(correctionPair(part, hit, { ...before, text: "🚀旧版，新版。" }, after, []), undefined);
  assert.equal(correctionPair(part, { ...hit, end: 14 }, before, after, []), undefined);
});

test("a citation can only review the exact assistant quote sent with its own completed question", () => {
  const part = quote("root");
  const turn = { ...reply("answer"), hasSavedMessageReferences: true, messageReferences: [part] };
  const source = { runId: "answer", messageReference: part, messageCreatedAt: part.created_at, snippet: part.excerpt };
  assert.equal(sentCitationQuote(turn, source), part);
  for (const update of [{ runId: "root" }, { runId: "another" }, { messageCreatedAt: "2026-12-13T00:00:00Z" },
    { snippet: "新版" }, { messageReference: quote("root", 1, 3) }, { messageReference: { ...part, thread_id: "other" } },
    { messageReference: { ...part, role: "user" as const } }]) {
    assert.equal(sentCitationQuote(turn, { ...source, ...update }), undefined);
  }
  for (const change of [{ status: "failed" as const }, { optimistic: true }, { hasSavedMessageReferences: false },
    { messageReferences: [part, part] }, { messageReferences: [] }, { replyCorrectionRunId: "root" }]) {
    assert.equal(sentCitationQuote({ ...turn, ...change }, source), undefined);
  }
});

test("a selected new passage must be from the verified correction and its saved message", () => {
  const part = quote("root");
  const hit = { run_id: "revised", start: 4, end: 6, created_at: "2026-12-12T13:00:00Z", instruction: "只改第二处" };
  const lookup = { reference: part, corrections: [hit] };
  const preview = { ...quote("revised"), created_at: hit.created_at, excerpt: "新版" };
  assert.equal(verifiedCorrectionQuote(part, lookup, hit, preview), true);
  for (const changes of [{ run_id: "root" }, { run_id: "foreign" }, { created_at: part.created_at },
    { thread_id: "foreign" }, { role: "user" as const }]) {
    assert.equal(verifiedCorrectionQuote(part, lookup, hit, { ...preview, ...changes }), false);
  }
  assert.equal(verifiedCorrectionQuote(part, { ...lookup, corrections: [] }, hit, preview), false);
});
