import assert from "node:assert/strict";
import test from "node:test";
import type { MessageReferencePart } from "@alcuin/contracts";
import { quotedResultStep, resultQuoteOffsets } from "./task-result-quote.ts";

const part: MessageReferencePart = {
  type: "message_reference", thread_id: "thread", run_id: "run", role: "assistant",
  start: 5, end: 8, excerpt: "原🌙文", thread_title: "Task", created_at: "",
};

test("only a verified completed step in the same thread and run can replace the task summary", () => {
  const step = {
    id: "step", title: "Read", ordinal: 1, completedReply: true, runId: "run",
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
