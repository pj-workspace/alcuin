import assert from "node:assert/strict";
import type { ExecutionEvent } from "@alcuin/contracts";
import { buildAnswerHistory } from "./questions/answer-history.ts";
import { optimisticTurn } from "./thread-session-reducer.ts";
import { pairedAnswerId, pairedRevisionId, sentenceSelection, sourceSelectionMap } from "./message-source-selection.ts";

const ordinary = sourceSelectionMap("🌱\r\n", "a\rb", "c");
assert.equal(ordinary.text, "🌱\na\nbc");
assert.deepEqual(ordinary.offsets, [0, -1, 1, 3, 4, 5, 6, 7]);
assert.deepEqual([ordinary.initialStart, ordinary.initialEnd, ordinary.splitNewline], [3, 6, false]);
assert.equal(sourceSelectionMap("a\r", "\nb", "").splitNewline, true);
assert.equal(sourceSelectionMap("", "a\r", "\nb").splitNewline, true);
assert.equal(sourceSelectionMap("a", "\r\n", "b").splitNewline, false);

const english = "  Hello 🌱!   Next sentence.\nHello 🌱!";
function selected(text: string, at: number, locale: string) {
  const range = sentenceSelection(text, at, at, "none", locale);
  return Array.isArray(range) ? text.slice(...range) : range;
}
assert.equal(selected(english, 0, "en"), "Hello 🌱!");
assert.equal(selected(english, english.indexOf("🌱") + 1, "en"), "Hello 🌱!");
assert.equal(selected(english, english.indexOf("Next"), "en"), "Next sentence.");
assert.deepEqual(sentenceSelection(english, english.length, english.length, "none", "en"), [english.lastIndexOf("Hello"), english.length]);
const chinese = "第一句。再来一句！\n另一行";
assert.deepEqual(sentenceSelection(chinese, 0, 4, "forward", "zh"), [0, 4]);
assert.deepEqual(sentenceSelection(chinese, 0, 8, "backward", "zh"), [0, 4]);
assert.equal(selected(chinese, 4, "zh"), "再来一句！");
assert.equal(selected(chinese, chinese.length, "zh"), "另一行");
assert.equal(selected("one line\ntwo lines", 10, "en"), "two lines");
assert.equal(sentenceSelection("  ", 1, 1, "none", "en"), null);

const clippedEnglish = "tial sentence. Whole sentence! Incompl";
const fromWindow = (text: string, index: number, locale: string, earlier = true, later = true) =>
  sentenceSelection(text, index, index, "none", locale, earlier, later);
assert.equal(fromWindow(clippedEnglish, 2, "en"), "clipped");
assert.deepEqual(fromWindow(clippedEnglish, 19, "en"), [15, 30]);
assert.equal(fromWindow(clippedEnglish, clippedEnglish.length, "en"), "clipped");
const clippedChinese = "前句残段。整句。尾句未完";
assert.equal(fromWindow(clippedChinese, 2, "zh"), "clipped");
assert.deepEqual(fromWindow(clippedChinese, 6, "zh"), [5, 8]);
assert.equal(fromWindow(clippedChinese, 10, "zh"), "clipped");
assert.deepEqual(fromWindow("前文。新的一句！”", 6, "zh"), [3, 9]);
assert.deepEqual(fromWindow("\n  Standalone line  \n", 8, "en"), [3, 18]);
assert.equal(fromWindow("  continuation. ", 5, "en"), "clipped");
assert.deepEqual(fromWindow("Known beginning.", 3, "en", false), [0, 16]);
assert.deepEqual(fromWindow("前文。确实到末尾", 5, "zh", true, false), [3, 8]);

const old = { thread_id: "chat", run_id: "old", role: "assistant" as const, start: 0, end: 5 };
const revised = { ...old, run_id: "revised" };
const origin = (id: string) => id === "revised" ? "old" : undefined;
assert.equal(pairedRevisionId("chat", [old, revised], origin), "revised");
assert.equal(pairedRevisionId("chat", [revised, old], origin), "revised");
assert.equal(pairedRevisionId("chat", [old, revised], () => null), undefined);
assert.equal(pairedRevisionId("other", [old, revised], origin), undefined);
assert.equal(pairedRevisionId("chat", [old, { ...revised, role: "user" }], origin), undefined);
assert.equal(pairedRevisionId("chat", [old, old], origin), undefined);

const answered_at = "2026-12-01T00:12:00Z";
const question = "Who is this for?";
function receipts(input_id: string, offset: number): ExecutionEvent[] {
  const event = (sequence: number, type: ExecutionEvent["type"], payload: Record<string, unknown>) =>
    ({ id: input_id + "-" + sequence, run_id: old.run_id, sequence: offset + sequence, timestamp: answered_at, type, payload } as ExecutionEvent);
  return [
    event(1, "input.required", { input_id, question }),
    event(2, "input.answered", { input_id, answer: "Original", answered_at }),
    event(3, "citation.created", {
      source: "human_answer", snippet: "Original", citation_id: "s" + (offset + 1), locator: "answer://chat/old/" + input_id,
      metadata: { kind: "human_answer", thread_id: "chat", run_id: old.run_id, input_id, question, answered_at },
    }),
  ];
}
const source = { ...optimisticTurn("source", "Draft", []), runId: old.run_id, status: "completed" as const,
  optimistic: false, events: [...receipts("q1", 0), ...receipts("q2", 3)] };
const change = (runId: string, input_id: string, event_id = input_id + "-3") => ({
  ...source, runId, confirmedInput: runId, events: [], createdAt: answered_at,
  answerUpdate: { type: "answer_update" as const, run_id: old.run_id, input_id, event_id, question },
});
const history = buildAnswerHistory("chat", [
  source, change("first", "q1"), change("other", "q2"), change("middle", "q1"), change("last", "q1"),
  change("forged", "q1", "q2-3"), { ...change("pending", "q1"), confirmedInput: undefined },
]);
const first = { ...old, run_id: "first" };
const last = { ...old, run_id: "last" };
const other = { ...old, run_id: "other" };
assert.equal(pairedAnswerId("chat", [old, last], history), "last");
assert.equal(pairedAnswerId("chat", [other, old], history), "other");
assert.equal(pairedAnswerId("chat", [last, first], history), "last");
assert.equal(pairedAnswerId("chat", [first, last], history), "last");
assert.equal(pairedAnswerId("chat", [first, other], history), undefined);
assert.equal(pairedAnswerId("chat", [first, first], history), undefined);
assert.equal(pairedAnswerId("chat", [old, first, last], history), undefined);
assert.equal(pairedAnswerId("chat", undefined, history), undefined);
assert.equal(pairedAnswerId("chat", [old, { ...first, role: "user" }], history), undefined);
assert.equal(pairedAnswerId("chat", [old, { ...first, thread_id: "elsewhere" }], history), undefined);
assert.equal(pairedAnswerId("elsewhere", [old, first].map(p => ({ ...p, thread_id: "elsewhere" })), history), undefined);
for (const run_id of ["forged", "missing", "pending"]) {
  assert.equal(pairedAnswerId("chat", [old, { ...old, run_id }], history), undefined);
}
