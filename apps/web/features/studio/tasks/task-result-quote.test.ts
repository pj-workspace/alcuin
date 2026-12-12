import assert from "node:assert/strict";
import test from "node:test";
import type { MessageReferencePart } from "@alcuin/contracts";
import { quotedResultStep, resultQuoteOffsets, resultQuoteSelection } from "./task-result-quote.ts";

const part: MessageReferencePart = {
  type: "message_reference", thread_id: "thread", run_id: "run", role: "assistant",
  start: 5, end: 8, excerpt: "原🌙文", thread_title: "Task", created_at: "",
};

test("only a verified completed step in the same thread and run can replace the task summary", () => {
  const step = {
    id: "step", title: "Read", ordinal: 1, completedReply: true, runId: "run", attemptId: "attempt",
    messageId: null, content: "preview", needsFullText: true, hasSources: false,
  };
  const landing = { stepId: step.id, part };
  assert.equal(quotedResultStep("thread", [undefined, step], landing), step);
  assert.equal(quotedResultStep("thread", [step], landing), step);
  assert.equal(quotedResultStep("other", [step], landing), undefined);
  assert.equal(quotedResultStep("thread", [step], { ...landing, part: { ...part, role: "user" } }), undefined);
  for (const changes of [{ completedReply: false }, { runId: "other" }, { id: "other" }]) {
    assert.equal(quotedResultStep("thread", [{ ...step, ...changes }], landing), undefined);
  }
});

test("verified code point offsets identify the exact repeated passage even after astral characters", () => {
  const text = "😀原🌙文 原🌙文";
  assert.deepEqual(resultQuoteOffsets(text, part), { from: 7, to: text.length });
  assert.deepEqual(resultQuoteOffsets(text, { ...part, start: 1, end: 4 }), { from: 2, to: 6 });
  for (const changes of [{ start: 0 }, { start: -1 }, { start: 5.5 }, { end: 9 }, { end: 5 }, { excerpt: "原文" }]) {
    assert.equal(resultQuoteOffsets(text, { ...part, ...changes }), null);
  }
  assert.equal(resultQuoteOffsets("😀原🌙文 已变更", part), null);
});

test("the picker uses saved code points while highlighting uses UTF-16 even deep in a long reply", () => {
  const before = "原🌙文\r\n".repeat(1000);
  const start = [...before].length;
  const excerpt = "原🌙文\r\n结尾";
  const end = start + [...excerpt].length;
  const text = before + excerpt + "原🌙文";
  assert.deepEqual(resultQuoteSelection(text, { ...part, start, end, excerpt }, 1200), {
    offsets: { from: before.length, to: before.length + excerpt.length },
    range: { start, end },
  });
});

test("mismatched, oversized or unrepresentable quotes require explicit reselection", () => {
  const empty = { start: 0, end: 0 };
  assert.deepEqual(resultQuoteSelection("😀原🌙文 已变更", part, 1200), { offsets: null, range: empty });
  for (const [start, end] of [[0, 2], [2, 4]]) {
    const text = "甲\r\n乙";
    assert.deepEqual(resultQuoteSelection(text, { ...part, start, end, excerpt: text.slice(start, end) }, 1200).range, empty);
  }
  for (const end of [1200, 1201]) {
    const excerpt = "🌙".repeat(end);
    assert.deepEqual(resultQuoteSelection(excerpt, { ...part, start: 0, end, excerpt }, 1200).range,
      end === 1200 ? { start: 0, end } : empty);
  }
});
