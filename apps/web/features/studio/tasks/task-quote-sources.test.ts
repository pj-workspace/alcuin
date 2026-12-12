import assert from "node:assert/strict";
import test from "node:test";
import type { MessageReferencePart, MessageReferencePointer } from "@alcuin/contracts";
import { createTaskQuoteTurnSelector, indexTaskQuoteSources, lookupTaskQuoteSource } from "./task-quote-sources.ts";

const pointer: MessageReferencePointer = {
  thread_id: "thread", run_id: "step", role: "assistant", start: 4, end: 8,
};
const quote: MessageReferencePart = {
  ...pointer, type: "message_reference", excerpt: " 🌙文\n", thread_title: "Task", created_at: "2026-01-01T00:00:00Z",
};
const turn = {
  runId: "answer", optimistic: false, status: "completed" as const,
  hasSavedMessageReferences: true, messageReferences: [quote],
};
const source = { runId: "answer", messageReference: pointer, snippet: quote.excerpt };

test("stream deltas preserve the same quote index inputs until a saved turn changes", () => {
  const select = createTaskQuoteTurnSelector();
  const saved = { ...turn, id: "answer", input: "Check", attachments: [], assistantText: "Yes", events: [], createdAt: "" };
  const current = { ...saved, id: "next", runId: "next", status: "running" as const };
  const first = select([saved, current]);
  assert.deepEqual(first, [saved]);
  assert.equal(select([saved, { ...current, assistantText: "still streaming" }]), first);
  assert.notEqual(select([saved, { ...current, status: "completed" }]), first);
  assert.deepEqual(select([{ ...saved, hasSavedMessageReferences: false }]), []);
});

test("a citation resolves to the original saved quote only on the answer that used it", () => {
  const index = indexTaskQuoteSources("thread", [turn, { ...turn, runId: "other", messageReferences: [] }]);
  assert.equal(lookupTaskQuoteSource(index, source), quote);
  assert.equal(lookupTaskQuoteSource(index, { ...source, runId: "other" }), undefined);
  assert.equal(lookupTaskQuoteSource(index, { ...source, messageReference: undefined }), undefined);
  for (const snippet of [null, "", quote.excerpt.trim(), " 🌙字\n"]) {
    assert.equal(lookupTaskQuoteSource(index, { ...source, snippet }), undefined);
  }
  for (const changes of [{ thread_id: "other" }, { run_id: "other" }, { role: "user" as const }, { start: 9, end: 13 }]) {
    assert.equal(lookupTaskQuoteSource(index, { ...source, messageReference: { ...pointer, ...changes } }), undefined);
  }
});

test("cross-thread, optimistic, missing and self-referential quotes cannot link a step", () => {
  assert.equal(lookupTaskQuoteSource(indexTaskQuoteSources("other", [turn]), source), undefined);
  for (const changes of [{ optimistic: true }, { runId: null }, { runId: "step" }, { messageReferences: undefined }]) {
    assert.equal(indexTaskQuoteSources("thread", [{ ...turn, ...changes }]).size, 0);
  }
});

test("settling a run does not prove that the server returned its saved input", () => {
  for (const hasSavedMessageReferences of [undefined, false]) {
    assert.equal(indexTaskQuoteSources("thread", [{ ...turn, hasSavedMessageReferences }]).size, 0);
  }
  for (const status of ["running", "failed", "cancelled"] as const) {
    assert.equal(indexTaskQuoteSources("thread", [{ ...turn, status }]).size, 0);
  }
});

test("even matching pointers must describe valid assistant excerpts in Unicode code points", () => {
  for (const changes of [
    { role: "user" as const }, { run_id: "" }, { start: -1, end: 3 }, { start: 0.5, end: 4.5 },
    { start: 2 ** 53, end: 2 ** 53 + 4 }, { end: 4 }, { end: 9 }, { excerpt: "    " },
    { excerpt: "a".repeat(1201), end: 1205 },
  ]) {
    const part = { ...quote, ...changes };
    const index = indexTaskQuoteSources("thread", [{ ...turn, messageReferences: [part] }]);
    assert.equal(lookupTaskQuoteSource(index, { ...source, messageReference: part, snippet: part.excerpt }), undefined);
  }
});

test("conflicting saved excerpts cannot be disambiguated by citation text", () => {
  const messageReferences = [quote, { ...quote, excerpt: " 🌙字\n" }, quote];
  const index = indexTaskQuoteSources("thread", [{ ...turn, messageReferences }]);
  assert.equal(lookupTaskQuoteSource(index, source), undefined);
});
