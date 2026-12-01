import assert from "node:assert/strict";
import test from "node:test";
import { composerDraftKey, createComposerDraftStore } from "./composer-draft-store.ts";

const key = composerDraftKey("workspace", "agent", null);
const thread = composerDraftKey("workspace", "agent", "thread");
function fixture() {
  const contents = new Map<string, string>();
  const storage = () => ({
    getItem: (k: string) => contents.get(k) ?? null,
    setItem: (k: string, v: string) => { contents.set(k, v); },
    removeItem: (k: string) => { contents.delete(k); },
  });
  return { contents, store: createComposerDraftStore(storage), reload: () => createComposerDraftStore(storage) };
}

test("citation drafts save only ordered event pointers and ignore stale lookups and acknowledgements", () => {
  const { store, contents, reload } = fixture();
  const pointer = { run_id: "old-run", event_id: "evt-1" };
  const snapshot = { ...pointer, type: "citation_reference" as const, citation_id: "s1", source: "archive", label: "First",
    snippet: "operator-only excerpt", locator: "https://example.org/notice", retrieved_at: "2026-12-01T09:00:00Z", metadata: {} };
  assert.equal(store.addCitation(thread, pointer), true);
  const first = store.read(thread).citations[0]!;
  store.addCitation(thread, pointer);
  assert.equal(store.read(thread).citations.length, 1);
  store.removeCitations(thread, [first]);
  store.addCitation(thread, pointer);
  store.resolveCitation(thread, first, snapshot);
  assert.equal(store.read(thread).citations[0]!.snapshot, null);
  const fresh = store.read(thread).citations[0]!;
  store.resolveCitation(thread, fresh, { ...snapshot, event_id: "wrong-event" });
  assert.equal(store.read(thread).citations[0]!.failed, true);
  store.retryCitation(thread, pointer);
  store.resolveCitation(thread, store.read(thread).citations[0]!, snapshot);
  store.removeCitations(thread, [first]);
  assert.equal(store.read(thread).citations[0]!.snapshot, snapshot);
  for (const event_id of ["evt-2", "evt-3", "evt-4"]) assert.equal(store.addCitation(thread, { ...pointer, event_id }), true);
  assert.equal(store.addCitation(thread, { ...pointer, event_id: "over-limit" }), false);
  assert.deepEqual(JSON.parse(contents.get(thread)!).citations, ["evt-1", "evt-2", "evt-3", "evt-4"].map(event_id => ({ ...pointer, event_id })));
  assert.doesNotMatch(contents.get(thread)!, /operator-only|example.org|retrieved_at/);
  assert.equal(reload().read(thread).citations.every(item => !item.snapshot && !item.failed), true);
});

test("promotes the first input into its created thread and isolates later edits", () => {
  const { store, reload } = fixture();
  store.writeText(key, "first question");
  const revision = store.read(key).revision;
  store.promote(key, thread);
  assert.equal(store.read(thread).revision, revision);
  store.writeText(key, "different conversation");
  assert.equal(reload().read(thread).text, "first question");
  assert.equal(reload().read(key).text, "different conversation");
});

test("passage drafts retain the editable question and persist only a scoped source pointer", () => {
  const { store, contents, reload } = fixture();
  const pointer = { attachment_id: "file", start: 14, end: 20, name: "report.pdf" };
  const passage = { ...pointer, type: "attachment_passage" as const, before: "secret before",
    match: "secret", after: "secret after", page_start: 2, page_end: 2,
    sha256: "digest", source_message_id: "message" };
  store.writeText(thread, "Explain this");
  assert.equal(store.stagePassage(thread, passage), true);
  const saved = JSON.parse(contents.get(thread)!);
  assert.deepEqual(saved.passage, pointer);
  assert.doesNotMatch(contents.get(thread)!, /secret|digest|source_message_id|page_start/);
  assert.equal(store.stagePassage(thread, { ...passage, end: 21 }), false);
  const cold = reload();
  const originalPointer = cold.read(thread).passagePointer!;
  assert.deepEqual(originalPointer, pointer);
  assert.equal(cold.read(thread).passage, null);
  assert.equal(cold.read(key).passagePointer, null);
  assert.equal(cold.read(thread).text, "Explain this");
  assert.equal(cold.stagePassage(thread, passage), true);
  cold.removePassage(thread, originalPointer);
  assert.equal(cold.read(thread).passage, passage);
  cold.removePassage(thread, cold.read(thread).passagePointer!);
  assert.equal(cold.read(thread).passagePointer, null);
  assert.equal(reload().read(thread).text, "Explain this");
});

test("confirmed passage replacement is atomic and applies only to the indicated previous source", () => {
  const { store, reload } = fixture();
  const first = { attachment_id: "a", start: 0, end: 4, name: "source.txt", type: "attachment_passage" as const,
    match: "text", before: "", after: "", sha256: "sha", source_message_id: "message", page_start: null, page_end: null };
  const second = { ...first, start: 10, end: 14 };
  const third = { ...first, attachment_id: "b" };
  store.writeText(thread, "My question");
  store.stagePassage(thread, first);
  const observed: unknown[] = [];
  const unsubscribe = store.subscribe(() => observed.push(store.read(thread).passage));
  assert.equal(store.stagePassage(thread, second), false);
  assert.equal(store.stagePassage(thread, second, third), false);
  assert.equal(store.stagePassage(thread, second, first), true);
  assert.equal(store.stagePassage(thread, third, first), false);
  assert.deepEqual(observed, [second]);
  const saved = reload().read(thread);
  assert.equal(saved.passagePointer?.start, 10);
  assert.equal(saved.text, "My question");
  store.removePassage(thread, store.read(thread).passagePointer!);
  assert.equal(store.stagePassage(thread, third, second), false);
  assert.equal(store.read(thread).passagePointer, null);
  unsubscribe();
});

test("rewrite drafts persist scoped version and offsets while keeping document text in memory", () => {
  const { store, contents, reload } = fixture();
  const reference = {
    type: "artifact_reference" as const, artifact_id: "artifact", title: "Notice", version: 3,
    selection: { start: 0, end: 4 }, content: "Private source text", sha256: "",
    content_type: "text/markdown" as const, source_run_id: "run",
  };
  store.setDocument(thread, reference);
  assert.equal(store.read(thread).reference, reference);
  assert.doesNotMatch(contents.get(thread)!, /Private source text/);
  assert.equal(reload().read(thread).reference, null);
  assert.deepEqual(reload().read(thread).rewriteSource, {
    kind: "artifact", artifact_id: "artifact", name: "Notice", version: 3, selection: { start: 0, end: 4 },
  });
  store.setDocument(thread, null);
  assert.equal(contents.has(thread), false);
});

test("message excerpts keep ordered scoped pointers across promotion, reload and failed previews", () => {
  const { store, contents, reload } = fixture();
  const first = { thread_id: "source", run_id: "r", role: "assistant" as const, start: 2, end: 9 };
  const second = { ...first, thread_id: "other" };
  store.writeText(key, "Explain these messages");
  assert.equal(store.addMessages(key, [first, second]), true);
  assert.equal(store.addMessages(key, [first]), true);
  const fromDraft = store.read(key).messages[0]!;
  const part = { ...first, type: "message_reference" as const, excerpt: "private", thread_title: "Source", created_at: "2026-12-01T00:00:00Z" };
  store.resolveMessage(key, fromDraft, part);
  store.promote(key, thread);
  assert.equal(store.read(key).messages.length, 0);
  assert.equal(store.read(thread).messages[0]!.snapshot, part);
  assert.doesNotMatch(contents.get(thread)!, /private|created_at|thread_title/);
  const restored = reload();
  assert.deepEqual(restored.read(thread).messages.map(item => item.pointer), [first, second]);
  const pending = restored.read(thread).messages[0]!;
  restored.resolveMessage(thread, pending, { ...part, end: 10 });
  assert.equal(restored.read(thread).messages[0]!.failed, true);
  restored.retryMessage(thread, restored.read(thread).messages[0]!);
  restored.removeMessages(thread, [pending]);
  assert.equal(restored.read(thread).messages[0]!.failed, false);
  assert.equal(restored.addMessages(thread, [10, 20, 30].map(start => ({ ...first, start, end: start + 7 }))), false);
  assert.equal(restored.read(thread).messages.length, 2);
});

test("adjusting a quote keeps its order and draft, and persists only its new range", () => {
  const { store, contents, reload } = fixture();
  const pointer = { thread_id: "source", run_id: "run", role: "user" as const, start: 2, end: 8 };
  const sibling = { ...pointer, start: 9, end: 12 };
  store.writeText(key, "Compare decisions");
  store.addMessages(key, [pointer, sibling]);
  const [expected, other] = store.read(key).messages;
  const part = { ...pointer, type: "message_reference" as const, start: 1, end: 4, excerpt: "🌿改动", thread_title: "Review", created_at: "2026-12-02T08:00:00Z" };
  assert.equal(store.replaceMessage(key, expected!, { ...part, ...sibling }), false);
  assert.equal(store.replaceMessage(key, expected!, { ...part, thread_id: "another" }), false);
  assert.equal(store.replaceMessage(key, expected!, { ...part, excerpt: " " }), false);
  assert.equal(store.replaceMessage(key, expected!, part), true);
  assert.equal(store.read(key).text, "Compare decisions");
  assert.equal(store.read(key).messages[0]!.snapshot, part);
  assert.equal(store.read(key).messages[0]!.rowId, expected!.rowId);
  assert.equal(store.read(key).messages[1], other);
  assert.equal(store.replaceMessage(key, expected!, part), false);
  assert.doesNotMatch(contents.get(key)!, /🌿|created_at|Review/);
  assert.deepEqual(reload().read(key).messages.map(item => item.pointer), [{ ...pointer, start: 1, end: 4 }, sibling]);
});
