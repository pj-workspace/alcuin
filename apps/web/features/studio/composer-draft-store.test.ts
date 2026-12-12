import assert from "node:assert/strict";
import test from "node:test";
import type { ArtifactReferenceMessagePart } from "@alcuin/contracts";
import { composerDraftKey, createComposerDraftStore } from "./composer-draft-store.ts";

const key = composerDraftKey("workspace", "agent", null);
const thread = composerDraftKey("workspace", "agent", "thread");
const part: ArtifactReferenceMessagePart = {
  type: "artifact_reference", artifact_id: "id", title: "Doc", content: "private excerpt",
  version: 1, content_type: "text/markdown", source_run_id: "run", sha256: "hash",
};
function fixture() {
  const contents = new Map<string, string>();
  const storage = () => ({
    getItem: (k: string) => contents.get(k) ?? null,
    setItem: (k: string, v: string) => { contents.set(k, v); },
    removeItem: (k: string) => { contents.delete(k); },
  });
  return { contents, store: createComposerDraftStore(storage), reload: () => createComposerDraftStore(storage) };
}

test("a pending follow-up guards only that thread and draft until the creation response", () => {
  const { store, contents, reload } = fixture();
  store.writeText(thread, "same draft");
  store.writeText(key, "same draft");
  const revision = store.read(thread).revision;
  const before = contents.get(thread);
  const release = store.beginFollowup(thread, revision)!;
  assert.equal(store.read(thread).pendingFollowup, revision);
  assert.equal(store.beginFollowup(thread, revision), null);
  assert.equal(store.read(key).pendingFollowup, undefined);
  assert.equal(contents.get(thread), before);
  assert.equal(reload().read(thread).pendingFollowup, undefined);
  store.writeText(thread, "next draft");
  const next = store.read(thread).revision;
  const releaseNext = store.beginFollowup(thread, next)!;
  release();
  assert.equal(store.acceptText(thread, revision), false);
  assert.equal(store.read(thread).pendingFollowup, next);
  releaseNext();
  assert.equal(store.read(thread).pendingFollowup, undefined);
  assert.equal(store.read(thread).text, "next draft");
});

test("promoting a draft retains media and CAS identity, then isolates new edits", () => {
  const { store } = fixture();
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications++; });
  store.writeText(key, "hello");
  const revision = store.read(key).revision;
  const file = new File(["clip"], "voice.ogg");
  store.setVoice(key, file);
  store.setReference(key, part);
  store.setAttachmentNames(key, ["file.pdf"]);
  store.setMode(key, "plan");
  store.promote(key, thread);
  assert.equal(store.read(thread).revision, revision);
  assert.equal(store.read(thread).reference, part);
  assert.equal(store.read(thread).voice, file);
  assert.equal(store.read(key).voice, null);
  assert.equal(store.acceptText(key, revision), false);
  assert.equal(store.acceptText(thread, revision), true);
  assert.equal(store.read(thread).voice, file);
  store.writeText(thread, (text) => text + "hello");
  assert.equal(store.acceptText(thread, revision), false);
  assert.equal(store.read(thread), store.read(thread));
  assert.equal(notifications, 8);
  unsubscribe();
  store.setVoice(thread, null);
  assert.equal(notifications, 8);
});

test("reload restores only text, mode, and missing source names, preserving multiplicity", () => {
  const { contents, store, reload } = fixture();
  store.writeText(key, "a draft");
  store.setMode(key, "plan");
  store.setVoice(key, new File(["clip"], "private.ogg"));
  store.setReference(key, part);
  store.setAttachmentNames(key, ["file.pdf", "file.pdf"]);
  assert.doesNotMatch(contents.get(key)!, /private|source_run_id/);
  const cold = reload();
  assert.deepEqual(cold.read(key).missingSources, ["file.pdf", "file.pdf", "Doc"]);
  assert.equal(cold.read(key).text, "a draft");
  assert.equal(cold.read(key).mode, "plan");
  assert.equal(cold.read(key).voice, null);
  assert.equal(cold.read(key).reference, null);
  cold.setAttachmentNames(key, ["other"]);
  cold.setAttachmentNames(key, ["other", "file.pdf"]);
  cold.setAttachmentNames(key, ["other", "file.pdf"]);
  assert.deepEqual(cold.read(key).missingSources, ["file.pdf", "Doc"]);
  cold.setReference(key, part);
  assert.deepEqual(cold.read(key).missingSources, ["file.pdf"]);
  cold.dismissMissing(key);
  assert.deepEqual(cold.read(key).missingSources, []);
  assert.deepEqual(reload().read(key).missingSources, ["other", "file.pdf", "Doc"]);
});

test("voice reviews follow only their conversation, retain independent selections, and never enter storage", () => {
  const { store, contents, reload } = fixture();
  const first = {
    startedAt: "2026-12-01T02:30:00Z", model: "test-model",
    turns: [{ position: 1, role: "user" as const, text: "private remark" }],
  };
  store.parkVoice(key, { ...first, highlightedPositions: [1] }, [1]);
  store.parkVoice(key, { ...first, turns: [{ ...first.turns[0], text: "second session" }] }, []);
  const [a, b] = store.read(key).voiceReviews;
  assert.notEqual(a!.id, b!.id);
  assert.equal(contents.size, 0);
  store.promote(key, thread);
  assert.equal(store.read(key).voiceReviews.length, 0);
  assert.deepEqual(store.read(thread).voiceReviews.map(review => review.id), [a!.id, b!.id]);
  for (const other of [composerDraftKey("other", "agent", "thread"), composerDraftKey("workspace", "other", "thread")]) {
    assert.equal(store.read(other).voiceReviews.length, 0);
    store.toggleVoiceHighlight(other, a!.id, 1);
    assert.equal(store.consumeVoiceReview(other, b!.id), false);
  }
  assert.deepEqual(store.read(thread).voiceReviews[0]!.highlightedPositions, [1]);
  store.toggleVoiceHighlight(thread, a!.id, 1);
  store.toggleVoiceHighlight(thread, b!.id, 1);
  const marked = store.read(thread);
  store.toggleVoiceHighlight(thread, b!.id, 999);
  assert.equal(store.read(thread), marked);
  assert.deepEqual(marked.voiceReviews[0]!.highlightedPositions ?? [], []);
  assert.deepEqual(marked.voiceReviews[1]!.highlightedPositions, [1]);
  assert.deepEqual(marked.voiceReviews[1]!.excludedPositions, []);
  store.correctVoiceTurn(thread, a!.id, 1, "corrected remark");
  assert.equal(store.read(thread).voiceReviews[0]!.turns[0]!.correction, "corrected remark");
  assert.deepEqual(store.read(thread).voiceReviews[0]!.excludedPositions, [1]);
  assert.equal(store.read(thread).voiceReviews[1]!.turns[0]!.correction, undefined);
  store.correctVoiceTurn(thread, a!.id, 1, undefined);
  assert.equal(store.read(thread).voiceReviews[0]!.turns[0]!.text, "private remark");
  assert.equal(store.read(thread).voiceReviews[0]!.turns[0]!.correction, undefined);
  store.correctVoiceTurn(thread, b!.id, 1, "corrected remark");
  store.setVoiceSelection(thread, b!.id, [1]);
  store.setVoiceSelection(thread, a!.id, []);
  assert.deepEqual(store.read(thread).voiceReviews.map(review => review.excludedPositions), [[], [1]]);
  store.writeText(thread, "my draft");
  const previousRevision = store.read(thread).revision;
  assert.equal(store.consumeVoiceReview(thread, a!.id, current => current + "\nchosen speech"), true);
  assert.equal(store.consumeVoiceReview(thread, a!.id, () => "stale"), false);
  assert.equal(store.acceptText(thread, previousRevision), false);
  assert.equal(store.read(thread).text, "my draft\nchosen speech");
  assert.deepEqual(store.read(thread).voiceReviews.map(review => review.id), [b!.id]);
  assert.doesNotMatch(contents.get(thread)!, /private remark|second session|corrected remark|test-model|excludedPositions|highlightedPositions/);
  assert.equal(reload().read(thread).voiceReviews.length, 0);
  assert.equal(store.consumeVoiceReview(thread, b!.id), true);
  assert.equal(store.read(thread).voiceReviews.length, 0);
});

test("a re-cited answer and its original occupy one source slot and persist only the first pointer", () => {
  for (const reversed of [false, true]) {
    const { store, contents, reload } = fixture();
    const original = { run_id: "original", event_id: "event-1" };
    store.addCitation(thread, original);
    store.addCitation(thread, { run_id: "later", event_id: "event-2" });
    const selections = [...store.read(thread).citations];
    if (reversed) selections.reverse();
    for (const item of selections) {
      store.resolveCitation(thread, item, {
        ...item.pointer, type: "citation_reference", citation_id: "s1", source: "human_answer",
        label: "private question", locator: "answer://thread/original/q1", snippet: "private answer",
        retrieved_at: "2026-12-01T00:12:00Z", metadata: { kind: "human_answer" },
      });
    }
    assert.deepEqual(store.read(thread).citations.map(item => item.pointer), [original]);
    assert.doesNotMatch(contents.get(thread)!, /answer:|private|human_answer|event-2/);
    assert.deepEqual(reload().read(thread).citations, [{ pointer: original, snapshot: null, failed: false }]);
  }
});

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

test("replacing a corrected answer publishes once in a full draft and persists only ordered pointers", () => {
  const { store, contents, reload } = fixture();
  store.writeText(thread, "Keep my question");
  const pointers = ["first", "original", "third", "last"].map(run_id => ({ run_id, event_id: "evt" }));
  for (const pointer of pointers) store.addCitation(thread, pointer);
  const pointer = { run_id: "updated", event_id: "new-event" };
  const snapshot = {
    ...pointer, type: "citation_reference" as const, citation_id: "s1", source: "human_answer",
    label: "private question", locator: "answer://thread/updated/q1", snippet: "private correction",
    retrieved_at: "2026-12-12T08:00:00Z", metadata: { kind: "human_answer" },
  };
  store.resolveCitation(thread, store.read(thread).citations[1]!, {
    ...snapshot, ...pointers[1]!, locator: "answer://thread/original/q1", snippet: "original",
  });
  const before = store.read(thread).citations;
  const expected = before[1]!;
  let changes = 0;
  store.subscribe(() => changes++);
  assert.equal(store.replaceCitation(thread, expected, snapshot), true);
  store.removeCitations(thread, [expected]);
  assert.equal(changes, 1);
  const draft = store.read(thread);
  assert.equal(draft.text, "Keep my question");
  for (const index of [0, 2, 3]) assert.equal(draft.citations[index], before[index]);
  assert.deepEqual(draft.citations[1], { pointer, snapshot, failed: false });
  pointers[1] = pointer;
  assert.deepEqual(JSON.parse(contents.get(thread)!).citations, pointers);
  assert.deepEqual(reload().read(thread).citations, pointers.map(pointer => ({ pointer, snapshot: null, failed: false })));
});

test("a stale answer replacement or a duplicate pointer or locator leaves every citation untouched", () => {
  const { store } = fixture();
  const original = { run_id: "original", event_id: "evt" };
  const sibling = { run_id: "other", event_id: "evt" };
  const snapshot = {
    run_id: "updated", event_id: "evt", type: "citation_reference" as const, citation_id: "s1",
    source: "human_answer", label: "question", locator: "answer://thread/updated/q1", snippet: "correction",
    retrieved_at: "2026-12-12T08:00:00Z", metadata: { kind: "human_answer" },
  };
  store.addCitation(thread, original);
  const stale = store.read(thread).citations[0]!;
  store.removeCitations(thread, [stale]);
  store.addCitation(thread, original);
  store.addCitation(thread, sibling);
  const locator = "answer://thread/other/q1";
  store.resolveCitation(thread, store.read(thread).citations[1]!, { ...snapshot, ...sibling, locator });
  const before = store.read(thread);
  const expected = before.citations[0]!;
  let changes = 0;
  store.subscribe(() => changes++);
  assert.equal(store.replaceCitation(thread, stale, snapshot), false);
  assert.equal(store.replaceCitation(thread, expected, { ...snapshot, ...sibling }), false);
  assert.equal(store.replaceCitation(thread, expected, { ...snapshot, locator }), false);
  assert.equal(store.read(thread), before);
  assert.equal(changes, 0);
});

test("blocked session storage leaves a usable memory draft and exposes its status", () => {
  const store = createComposerDraftStore(() => { throw Error("blocked"); });
  store.writeText(key, "retained");
  assert.equal(store.read(key).memoryOnly, true);
  assert.equal(store.read(key).text, "retained");
  assert.notEqual(key, composerDraftKey("workspace", "agent", "null"));
});

test("a Canvas reference requires the same artifact and version, independent of display name", () => {
  const { store, reload } = fixture();
  store.setReference(key, part);
  const cold = reload();
  cold.setAttachmentNames(key, [part.title]);
  cold.setReference(key, { ...part, version: part.version + 1 });
  assert.deepEqual(cold.read(key).missingSources, [part.title]);
  cold.setReference(key, { ...part, artifact_id: "other" });
  assert.deepEqual(cold.read(key).missingSources, [part.title]);
  cold.setReference(key, { ...part, title: "Renamed" });
  assert.deepEqual(cold.read(key).missingSources, []);
});

test("same-named Canvas sources cannot replace files and legacy untyped names require acknowledgement", () => {
  const { store, contents, reload } = fixture();
  store.setAttachmentNames(thread, [part.title]);
  contents.set(key, JSON.stringify({ text: "old", mode: "chat", sources: [part.title] }));
  const cold = reload();
  cold.setReference(thread, part);
  assert.deepEqual(cold.read(thread).missingSources, [part.title]);
  cold.setReference(key, part);
  cold.setAttachmentNames(key, [part.title]);
  assert.deepEqual(cold.read(key).missingSources, [part.title]);
  cold.setReference(key, null);
  cold.setAttachmentNames(key, []);
  const again = reload();
  assert.deepEqual(again.read(key).missingSources, [part.title]);
  again.dismissMissing(key);
  assert.deepEqual(again.read(key).missingSources, []);
});

test("upload completion persists only identity fields and a wrong same-named replacement stays unresolved", () => {
  const { store, contents, reload } = fixture();
  const file = { name: "report.pdf", attachment_id: "first", sha256: "original", url: "secret-url" };
  store.setAttachments(key, [{ name: file.name }]);
  store.setAttachments(key, [file]);
  assert.doesNotMatch(contents.get(key)!, /secret-url|url/);
  const cold = reload();
  const expected = [{ kind: "file", name: file.name, attachment_id: "first", sha256: "original" }];
  assert.deepEqual(cold.read(key).missingPointers, expected);
  assert.equal(cold.read(key).missingPointers, cold.read(key).missingPointers);
  cold.setAttachments(key, [{ name: file.name }]);
  cold.setAttachments(key, [{ name: file.name, attachment_id: "wrong", sha256: "different" }]);
  assert.deepEqual(cold.read(key).missingPointers, expected);
  cold.setAttachments(key, [{ name: "renamed.pdf", attachment_id: "replacement", sha256: "original" }]);
  assert.deepEqual(cold.read(key).missingPointers, []);
});

test("restoring duplicate identities consumes one slot per attachment and retains order across retries", () => {
  const { store, reload } = fixture();
  const a = { name: "same", attachment_id: "a", sha256: "a-hash" };
  const b = { name: "same", attachment_id: "b", sha256: "b-hash" };
  const files = [a, b, a].map((file) => ({ kind: "file", ...file }));
  store.setAttachments(key, [a, b, a]);
  const cold = reload();
  cold.setAttachments(key, [b]);
  assert.deepEqual(cold.read(key).missingPointers, [files[0], files[2]]);
  assert.deepEqual(reload().read(key).missingPointers, files);
  cold.setAttachments(key, [b, a]);
  cold.setAttachments(key, [a, b]);
  assert.deepEqual(cold.read(key).missingPointers, [files[2]]);
  cold.setAttachments(key, [a, b, a]);
  assert.deepEqual(cold.read(key).missingPointers, []);
  assert.deepEqual(reload().read(key).missingPointers, files);
});

test("identical content preserves exact IDs before assigning replacement uploads", () => {
  const { store, reload } = fixture();
  const file = (id: string) => ({ name: "same", sha256: "same-hash", attachment_id: id });
  store.setAttachments(key, [file("a"), file("b")]);
  const cold = reload();
  cold.setAttachments(key, [file("replacement"), file("a")]);
  assert.deepEqual(reload().read(key).missingPointers.map((source) =>
    source.kind === "file" && source.attachment_id), ["a", "replacement"]);
});

test("explicit reference replacement consumes only the selected older version in its original position", () => {
  const { contents, reload } = fixture();
  const pointer = { kind: "artifact" as const, name: part.title, artifact_id: part.artifact_id, version: 1 };
  const newer = { ...part, version: 3, title: "Updated" };
  const other = { ...pointer, version: 3 };
  contents.set(key, JSON.stringify({ text: "", mode: "chat", sources: [pointer, other] }));
  const cold = reload();
  for (const invalid of [part, { ...newer, version: 0 }, { ...newer, artifact_id: "different" }]) {
    assert.equal(cold.replaceMissingReference(key, pointer, invalid), false);
  }
  assert.equal(cold.replaceMissingReference(key, pointer, newer), true);
  assert.equal(cold.read(key).reference, newer);
  assert.deepEqual(cold.read(key).missingPointers, [other]);
  assert.deepEqual(reload().read(key).missingPointers, [{ ...pointer, version: 3, name: "Updated" }, other]);
  assert.equal(cold.replaceMissingReference(key, other, { ...newer, version: 4 }), false);
  cold.setReference(key, null);
  assert.equal(cold.replaceMissingReference(key, pointer, newer), false);
  cold.dismissMissing(key);
  assert.equal(cold.replaceMissingReference(key, other, { ...newer, version: 4 }), false);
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
  store.setAttachments(thread, [{ name: "another.txt" }]);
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
  assert.deepEqual(saved.missingSources, ["another.txt"]);
  store.removePassage(thread, store.read(thread).passagePointer!);
  assert.equal(store.stagePassage(thread, third, second), false);
  assert.equal(store.read(thread).passagePointer, null);
  unsubscribe();
});

test("passage drafts recover only matching saved offsets and cannot be upgraded to whole documents", () => {
  const { store, contents, reload } = fixture();
  const selection = { start: 1, end: 4, text: "private excerpt" };
  store.setReference(key, { ...part, selection });
  assert.doesNotMatch(contents.get(key)!, /private|source_run_id/);
  const cold = reload();
  const pointer = cold.read(key).missingPointers[0]!;
  assert.deepEqual(pointer, { kind: "artifact", name: part.title, artifact_id: part.artifact_id, version: 1, selection: { start: 1, end: 4 } });
  assert.equal(cold.replaceMissingReference(key, pointer, { ...part, version: 2 }), false);
  cold.setReference(key, part);
  assert.equal(cold.read(key).missingPointers.length, 1);
  cold.setReference(key, { ...part, selection: { start: 2, end: 4 } });
  assert.equal(cold.read(key).missingPointers.length, 1);
  cold.setReference(key, { ...part, selection });
  assert.deepEqual(cold.read(key).missingPointers, []);
});

test("malformed passage pointers preserve draft instructions and require explicit dismissal", () => {
  const { contents, reload } = fixture();
  contents.set(key, JSON.stringify({ text: "rewrite", mode: "chat", sources: [
    { kind: "artifact", name: part.title, artifact_id: part.artifact_id, version: 1, selection: {} },
  ] }));
  const cold = reload();
  const pointer = cold.read(key).missingPointers[0]!;
  assert.equal(cold.read(key).text, "rewrite");
  assert.deepEqual(pointer, { kind: "artifact", name: part.title, artifact_id: part.artifact_id, version: 1, selection: null });
  assert.equal(cold.replaceMissingReference(key, pointer, { ...part, version: 2 }), false);
  cold.setReference(key, part);
  assert.equal(cold.read(key).missingPointers.length, 1);
  cold.dismissMissing(key);
  assert.equal(cold.read(key).missingPointers.length, 0);
});

test("explicit reselection replaces only missing passage pointers for that artifact in one update", () => {
  const { contents, reload } = fixture();
  const original = { kind: "artifact", name: part.title, artifact_id: part.artifact_id, version: 1 };
  const other = { ...original, artifact_id: "other", selection: { start: 0, end: 2 } };
  const file = { kind: "file", name: "file.pdf" };
  contents.set(key, JSON.stringify({ mode: "chat", text: "rewrite", sources: [
    file, { ...original, selection: null }, original, { ...original, selection: { start: 1, end: 4 } }, other,
  ] }));
  const cold = reload();
  let updates = 0;
  cold.subscribe(() => updates++);
  const chosen = { ...part, version: 2, selection: { start: 2, end: 5 } };
  cold.setSelectedRewrite(key, chosen);
  assert.equal(updates, 1);
  assert.equal(cold.read(key).reference, chosen);
  assert.deepEqual(cold.read(key).missingPointers, [file, original, other]);
  assert.deepEqual(JSON.parse(contents.get(key)!).sources, [file, { ...original, version: 2, selection: chosen.selection }, original, other]);
});

test("upgrades released drafts within their exact scope, preserving passage, citation and rewrite pointers", () => {
  const { contents, store, reload } = fixture();
  const old = 'alcuin:citation-draft:v1:["workspace","agent","thread"]';
  const citation = { run_id: "r", event_id: "e" };
  const passage = { attachment_id: "att", name: "Report", start: 0, end: 4 };
  const source = { kind: "artifact", artifact_id: "doc", name: "Notice", version: 2, selection: { start: 4, end: 9 } };
  contents.set(old, JSON.stringify({ text: "revise", citations: [citation], passage, sources: [source] }));
  for (const other of [key, composerDraftKey("other", "agent", "thread"), composerDraftKey("workspace", "other", "thread")]) {
    assert.equal(store.read(other).text, "");
  }
  assert.equal(contents.has(old), true);
  assert.equal(store.read(thread).mode, "chat");
  assert.equal(contents.has(old), false);
  const migrated = reload().read(thread);
  assert.equal(migrated.text, "revise");
  assert.deepEqual(migrated.passagePointer, passage);
  assert.deepEqual(migrated.missingPointers, [source]);
  assert.deepEqual(migrated.citations.map(item => item.pointer), [citation]);
});

test("clearing a current draft cannot uncover an older draft", () => {
  const { contents, store, reload } = fixture();
  const old = 'alcuin:citation-draft:v1:["workspace","agent",null]';
  contents.set(key, JSON.stringify({ text: "latest", mode: "chat", sources: [] }));
  contents.set(old, JSON.stringify({ text: "stale" }));
  assert.equal(store.read(key).text, "latest");
  store.writeText(key, "");
  assert.equal(contents.has(old), false);
  assert.equal(reload().read(key).text, "");
});

test("failed migration keeps the original draft available across reloads and retries on edit", () => {
  const old = 'alcuin:citation-draft:v1:["workspace","agent",null]';
  const original = JSON.stringify({ text: "legacy text" });
  const contents = new Map([[old, original]]);
  let blocked = true;
  const storage = () => ({
    getItem: (k: string) => contents.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (blocked) throw Error("quota exceeded");
      contents.set(k, v);
    },
    removeItem: (k: string) => { contents.delete(k); },
  });
  assert.equal(createComposerDraftStore(storage).read(key).memoryOnly, true);
  assert.equal(contents.get(old), original);
  const promoting = createComposerDraftStore(storage);
  promoting.promote(key, thread);
  assert.equal(promoting.read(thread).text, "legacy text");
  assert.equal(promoting.read(key).text, "");
  assert.equal(contents.get(old), original);
  const next = createComposerDraftStore(storage);
  assert.equal(next.read(key).text, "legacy text");
  assert.deepEqual(next.read(key).missingPointers, []);
  blocked = false;
  next.writeText(key, "edited");
  assert.equal(next.read(key).memoryOnly, false);
  assert.equal(contents.has(old), false);
  assert.equal(createComposerDraftStore(storage).read(key).text, "edited");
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
  assert.equal(restored.read(thread).messages[0]!.failure, "unavailable");
  restored.retryMessage(thread, restored.read(thread).messages[0]!);
  restored.removeMessages(thread, [pending]);
  assert.equal(restored.read(thread).messages[0]!.failure, null);
  assert.equal(restored.addMessages(thread, [10, 20, 30].map(start => ({ ...first, start, end: start + 7 }))), false);
  assert.equal(restored.read(thread).messages.length, 2);
});

test("retrying one restored excerpt preserves order and ignores late previews without persisting content", () => {
  const { store, contents, reload } = fixture();
  const first = { thread_id: "source", run_id: "r", role: "assistant" as const, start: 2, end: 4 };
  const second = { ...first, role: "user" as const };
  store.writeText(thread, "Keep this draft");
  store.addMessages(thread, [first, second]);
  const saved = contents.get(thread);
  const restored = reload();
  const [left, right] = restored.read(thread).messages;
  assert.ok(left && right);
  const part = { ...second, type: "message_reference" as const, excerpt: "🌿好", thread_title: "Private", created_at: "2026-12-01T00:00:00Z" };
  restored.resolveMessage(thread, left, null, "temporary");
  restored.resolveMessage(thread, right, { ...part, excerpt: "🌿" });
  const [temporary, unavailable] = restored.read(thread).messages;
  assert.ok(temporary && unavailable);
  assert.equal(temporary.failure, "temporary");
  assert.equal(unavailable.failure, "unavailable");
  assert.equal(unavailable.snapshot, null);
  restored.retryMessage(thread, unavailable);
  const retry = restored.read(thread).messages[1]!;
  assert.equal(retry.failure, null);
  restored.resolveMessage(thread, right, null);
  assert.equal(restored.read(thread).messages[1], retry);
  restored.resolveMessage(thread, retry, part);
  const ready = restored.read(thread);
  assert.equal(ready.messages[0], temporary);
  assert.equal(ready.messages[1]!.rowId, right.rowId);
  assert.equal(ready.messages[1]!.snapshot, part);
  assert.equal(ready.messages[1]!.failure, null);
  assert.equal(ready.text, "Keep this draft");
  assert.equal(contents.get(thread), saved);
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

test("adding verified reply text preserves the draft, repairs pending rows and stores only pointers", () => {
  const { store, contents, reload } = fixture();
  const quote = {
    thread_id: "source", run_id: "run-1", role: "assistant" as const,
    start: 7, end: 9, excerpt: "🌿字", type: "message_reference" as const,
    thread_title: "Private source", created_at: "2026-12-02T08:00:00Z",
  };
  store.writeText(thread, "Keep my question");
  const revision = store.read(thread).revision;
  store.addMessages(thread, [quote]);
  const pending = store.read(thread).messages[0]!;
  assert.equal(store.stageVerifiedMessage(thread, quote), "ready");
  const verified = store.read(thread).messages[0]!;
  assert.equal(verified.rowId, pending.rowId);
  assert.equal(verified.snapshot, quote);
  store.resolveMessage(thread, pending, null);
  assert.equal(store.read(thread).messages[0], verified);
  assert.equal(store.stageVerifiedMessage(thread, { ...quote, end: 10 }), "invalid");
  assert.equal(store.stageVerifiedMessage(thread, { ...quote, created_at: "" }), "invalid");
  for (const run_id of ["run-2", "run-3", "run-4"]) {
    assert.equal(store.stageVerifiedMessage(thread, { ...quote, run_id }), "ready");
  }
  assert.equal(store.stageVerifiedMessage(thread, quote), "ready");
  assert.equal(store.stageVerifiedMessage(thread, { ...quote, run_id: "run-5" }), "full");
  assert.equal(store.read(thread).messages.length, 4);
  assert.equal(store.read(thread).text, "Keep my question");
  assert.equal(store.read(thread).revision, revision);
  assert.doesNotMatch(contents.get(thread)!, /🌿字|Private source|created_at/);
  assert.ok(reload().read(thread).messages.every(item => item.snapshot === null));
});

test("a standalone web query survives promotion and reload and is consumed only by its own acceptance", () => {
  const { store, reload, contents } = fixture();
  const pending = { query: "", editing: "public words" };
  store.setWebSource(key, pending);
  assert.deepEqual(reload().read(key).webSource, pending);
  store.setMode(key, "plan");
  assert.equal(store.read(key).mode, "chat");
  const applied = { query: "public words", editing: null };
  store.setWebSource(key, applied);
  store.promote(key, thread);
  assert.deepEqual(reload().read(thread).webSource, applied);
  assert.equal(reload().read(key).webSource, null);
  const newer = { query: applied.query, editing: "revised words" };
  store.setWebSource(thread, newer);
  store.acceptWebSource(thread, applied);
  assert.equal(store.read(thread).webSource, newer);
  store.acceptWebSource(thread, newer);
  assert.equal(contents.has(thread), false);
});

test("accepting a query-only turn preserves independently typed next-turn text", () => {
  const { store, reload } = fixture();
  const source = { query: "public topic", editing: null };
  store.setWebSource(thread, source);
  const submitted = store.read(thread);
  store.writeText(thread, "my next message");
  assert.equal(store.acceptText(thread, submitted.revision), false);
  store.acceptWebSource(thread, source);
  assert.equal(reload().read(thread).text, "my next message");
  assert.equal(reload().read(thread).webSource, null);
});

test("an open query editor stays with its thread without importing message or attachment text", () => {
  const { store, reload } = fixture();
  store.writeText(thread, "private message");
  store.setAttachmentNames(thread, ["private.pdf"]);
  store.setWebSource(thread, { query: "", editing: "" });
  assert.deepEqual(reload().read(thread).webSource, { query: "", editing: "" });
  assert.equal(reload().read(key).webSource, null);
  store.setWebSource(thread, null);
  assert.equal(reload().read(thread).text, "private message");
  assert.deepEqual(reload().read(thread).missingSources, ["private.pdf"]);
});

test("question revisions preserve the ordinary draft and full editable text across sessions and reload", () => {
  const { store, reload } = fixture();
  const originalText = "😀".repeat(300);
  store.writeText(thread, "ordinary draft");
  const before = store.read(thread);
  assert.ok(store.beginQuestionRevision(thread, { runId: "first", originalText }));
  assert.equal(before.text, "ordinary draft");
  assert.equal(store.read(thread).text, originalText);
  assert.equal(store.read(thread).questionRevision?.originalText, "😀".repeat(240));
  assert.equal(store.read(key).questionRevision, null);
  assert.equal(reload().read(thread).text, originalText);
  store.writeText(thread, "");
  const restored = reload();
  assert.equal(restored.read(thread).text, "");
  assert.equal(restored.read(thread).questionRevision?.runId, "first");
  assert.equal(restored.beginQuestionRevision(thread, { runId: "second", originalText: "next" }), false);
  assert.ok(restored.cancelQuestionRevision(thread));
  assert.equal(reload().read(thread).text, "ordinary draft");
  assert.equal(reload().read(thread).questionRevision, null);
});

test("accepted revision restores the parked text only for the submitted edit", () => {
  const { store } = fixture();
  const source = { runId: "first", originalText: "original" };
  store.writeText(key, "ordinary");
  store.beginQuestionRevision(key, source);
  const submitted = store.read(key);
  store.promote(key, thread);
  assert.equal(store.acceptText(key, submitted.revision), false);
  store.writeText(thread, "new edit");
  assert.equal(store.acceptText(thread, submitted.revision), false);
  assert.equal(store.read(thread).text, "new edit");
  const edited = store.read(thread);
  store.cancelQuestionRevision(thread);
  store.beginQuestionRevision(thread, source);
  assert.equal(store.acceptText(thread, edited.revision), false);
  assert.ok(store.acceptText(thread, store.read(thread).revision));
  assert.equal(store.read(thread).text, "ordinary");
  assert.equal(store.read(thread).questionRevision, null);
});

test("staged sources and plan drafts block starting a revision without mutating the draft", () => {
  const { store, reload } = fixture();
  const source = { runId: "run", originalText: "question" };
  store.setAttachmentNames(thread, ["pending upload"]);
  const before = store.read(thread);
  assert.equal(store.beginQuestionRevision(thread, source), false);
  assert.equal(store.read(thread), before);
  assert.equal(reload().beginQuestionRevision(thread, source), false);
  store.setAttachmentNames(thread, []);
  store.setMode(thread, "plan");
  assert.equal(store.beginQuestionRevision(thread, source), false);
  store.setMode(thread, "chat");
  store.addCitation(thread, { run_id: "run", event_id: "event" });
  assert.equal(store.beginQuestionRevision(thread, source), false);
});

test("revision-only citations and quoted messages leave the composer with their revision", () => {
  const { store, reload } = fixture();
  const source = { runId: "source", originalText: "original" };
  const pointer = { thread_id: "thread", run_id: "source", role: "user", start: 0, end: 3 } as const;
  store.writeText(thread, "unrelated ordinary draft");
  for (const finish of ["cancel", "accept"]) {
    assert.ok(store.beginQuestionRevision(thread, source));
    store.addCitation(thread, { run_id: "source", event_id: "event" });
    const submitted = store.read(thread);
    store.addMessages(thread, [pointer]);
    assert.equal(store.acceptText(thread, submitted.revision), false);
    assert.equal(store.read(thread).messages.length, 1);
    assert.equal(store.read(thread).citations.length, 1);
    if (finish === "cancel") assert.ok(store.cancelQuestionRevision(thread));
    else assert.ok(store.acceptText(thread, store.read(thread).revision));
    const restored = reload().read(thread);
    assert.equal(restored.text, "unrelated ordinary draft");
    assert.equal(restored.messages.length, 0);
    assert.equal(restored.citations.length, 0);
  }
});

test("resolving revision quote and citation snapshots preserves the submitted revision identity", () => {
  const { store } = fixture();
  store.beginQuestionRevision(thread, { runId: "source", originalText: "question" });
  store.addCitation(thread, { run_id: "source", event_id: "event" });
  store.addMessages(thread, [{ thread_id: "thread", run_id: "source", role: "user", start: 0, end: 3 }]);
  const submitted = store.read(thread);
  store.resolveCitation(thread, submitted.citations[0]!, null);
  store.resolveMessage(thread, submitted.messages[0]!, null);
  assert.equal(store.read(thread).revision, submitted.revision);
  assert.ok(store.acceptText(thread, submitted.revision));
});

test("cancelling a revision keeps newly staged assets with the restored text", () => {
  const { store } = fixture();
  store.writeText(thread, "ordinary draft");
  store.beginQuestionRevision(thread, { runId: "source", originalText: "question" });
  store.setReference(thread, part);
  store.setAttachmentNames(thread, ["new.pdf"]);
  store.setWebSource(thread, { query: "research", editing: null });
  const voice = new File(["clip"], "voice.ogg");
  store.setVoice(thread, voice);
  assert.ok(store.cancelQuestionRevision(thread));
  const restored = store.read(thread);
  assert.equal(restored.reference, part);
  assert.equal(restored.voice, voice);
  assert.deepEqual(restored.attachmentNames, ["new.pdf"]);
  assert.equal(restored.webSource?.query, "research");
  assert.equal(restored.text, "ordinary draft");
});

test("model preferences belong to the conversation and survive submission, promotion and reload", () => {
  const { store, reload, contents } = fixture();
  const choice = { provider: "openai-compatible", model: "shared-model-id" };
  store.setModelControls(key, choice, "low");
  store.writeText(key, "First message");
  const revision = store.read(key).revision;
  store.promote(key, thread);
  assert.ok(store.acceptText(thread, revision));
  const cold = reload();
  assert.equal(cold.read(thread).text, "");
  assert.deepEqual(cold.read(thread).modelSelection, choice);
  assert.equal(cold.read(thread).reasoningEffort, "low");
  for (const other of [key, composerDraftKey("other", "agent", "thread"),
    composerDraftKey("workspace", "other", "thread"), composerDraftKey("workspace", "agent", "other")]) {
    assert.equal(cold.read(other).modelSelection, null);
    assert.equal(cold.read(other).reasoningEffort, null);
  }
  cold.setModelControls(key, { provider: "deepseek", model: choice.model }, "high");
  cold.setModelControls(thread, null, null);
  assert.equal(contents.has(thread), false);
  assert.deepEqual(reload().read(key).modelSelection, { provider: "deepseek", model: choice.model });
  cold.setModelControls(thread, null, "medium");
  assert.equal(reload().read(thread).reasoningEffort, "medium");
});

test("older drafts and malformed optional model preferences preserve the user's text", () => {
  const { contents, reload } = fixture();
  for (const optional of [{}, { modelSelection: { provider: "custom" }, reasoningEffort: {} }]) {
    contents.set(thread, JSON.stringify({ text: "Keep this", mode: "chat", sources: [], ...optional }));
    const draft = reload().read(thread);
    assert.equal(draft.text, "Keep this");
    assert.equal(draft.modelSelection, null);
    assert.equal(draft.reasoningEffort, null);
  }
});

test("trying another model stages only the original text and restores parked model controls", () => {
  for (const finish of ["cancel", "send"]) {
    const { store, reload } = fixture();
    const before = { provider: "first", model: "shared" };
    const after = { provider: "second", model: "shared" };
    store.writeText(thread, "park me");
    store.setModelControls(thread, before, "high");
    assert.equal(store.beginQuestionRevision(thread, { runId: "origin", originalText: "actual question" },
      { modelSelection: after, reasoningEffort: null }), true);
    const reopened = reload();
    const revision = reopened.read(thread);
    assert.deepEqual(revision.modelSelection, after);
    assert.equal(revision.questionRevision?.runId, "origin");
    assert.equal(revision.text, "actual question");
    if (finish === "cancel") reopened.cancelQuestionRevision(thread);
    else assert.equal(reopened.acceptText(thread, revision.revision), true);
    const restored = reload().read(thread);
    assert.equal(restored.text, "park me");
    assert.deepEqual(restored.modelSelection, before);
    assert.equal(restored.reasoningEffort, "high");
  }
});

test("two verified replies are staged atomically by source, including across reload and duplicate requests", () => {
  const { store, contents, reload } = fixture();
  const original = {
    thread_id: "thread", run_id: "r-old", role: "assistant" as const,
    start: 1, end: 3, excerpt: "🌿字", type: "message_reference" as const,
    thread_title: "Private title", created_at: "2026-12-12T08:00:00Z",
  };
  const revised = { ...original, run_id: "r-new" };
  store.writeText(thread, "What changed?");
  store.addMessages(thread, [original]);
  const pending = store.read(thread).messages[0]!;
  let changes = 0;
  store.subscribe(() => changes++);
  assert.equal(store.stageVerifiedMessages(thread, [original, { ...revised, end: 99 }]), "invalid");
  assert.equal(store.read(thread).messages[0], pending);
  assert.equal(changes, 0);
  assert.equal(store.stageVerifiedMessages(thread, [original, revised]), "ready");
  assert.equal(store.stageVerifiedMessages(thread, [original, revised]), "ready");
  assert.equal(changes, 1);
  assert.equal(store.read(thread).messages[0]?.rowId, pending.rowId);
  assert.deepEqual(store.read(thread).messages.map(x => x.snapshot), [original, revised]);
  assert.equal(store.read(thread).text, "What changed?");
  assert.doesNotMatch(contents.get(thread)!, /🌿字|Private title|created_at/);
  const reopened = reload().read(thread);
  assert.deepEqual(reopened.messages.map(x => x.pointer.run_id), ["r-old", "r-new"]);
  assert.ok(reopened.messages.every(x => !x.snapshot));
  store.stageVerifiedMessage(thread, { ...original, run_id: "r-3" });
  const full = store.read(thread);
  assert.equal(store.stageVerifiedMessages(thread, [
    { ...original, run_id: "r-4" }, { ...original, run_id: "r-5" },
  ]), "full");
  assert.equal(store.read(thread), full);
  assert.deepEqual(store.read(key).messages, []);
});

function answerSnapshot(run_id: string) {
  const retrieved_at = "2026-12-12T08:00:00Z";
  return {
    type: "citation_reference" as const, run_id, event_id: `event-${run_id}`, citation_id: null,
    source: "human_answer", label: "Private question", snippet: "Private answer",
    locator: `answer://thread/${run_id}/input`, retrieved_at,
    metadata: { kind: "human_answer", thread_id: "thread", run_id, input_id: "input",
      question: "Private question", answered_at: retrieved_at },
  };
}

test("answer snapshots append in selection order with one edit and persist only pointers", () => {
  const { store, contents, reload } = fixture();
  store.writeText(thread, "Compare these");
  store.setReference(thread, part);
  const existing = { ...answerSnapshot("web"), source: "web", locator: "https://example.org", metadata: {} };
  store.addCitation(thread, { run_id: existing.run_id, event_id: existing.event_id });
  store.resolveCitation(thread, store.read(thread).citations[0]!, existing);
  const before = store.read(thread);
  let changes = 0;
  store.subscribe(() => changes++);
  const answers = ["original", "update-1", "update-2"].map(answerSnapshot);
  assert.ok(store.addAnswerSnapshots(thread, answers));
  const after = store.read(thread);
  assert.equal(changes, 1);
  assert.equal(after.citations[0], before.citations[0]);
  assert.deepEqual(after.citations.map(item => item.snapshot), [existing, ...answers]);
  assert.equal(after.text, before.text);
  assert.equal(after.reference, part);
  const pointers = [existing, ...answers].map(({ run_id, event_id }) => ({ run_id, event_id }));
  assert.deepEqual(JSON.parse(contents.get(thread)!).citations, pointers);
  assert.deepEqual(reload().read(thread).citations, pointers.map(pointer => ({ pointer, snapshot: null, failed: false })));
});

test("invalid, duplicate and oversized answer selections leave the entire draft untouched", () => {
  const { store, contents } = fixture();
  const first = answerSnapshot("first");
  const second = answerSnapshot("second");
  const third = answerSnapshot("third");
  assert.ok(store.addAnswerSnapshots(thread, [first]));
  const before = store.read(thread);
  const saved = contents.get(thread);
  let changes = 0;
  store.subscribe(() => changes++);
  for (const invalid of [
    { ...third, source: "web" }, { ...third, snippet: " " }, { ...third, event_id: "" },
    { ...third, retrieved_at: "" }, { ...third, locator: "answer://other/third/input" },
    { ...third, metadata: { ...third.metadata, kind: "web" } },
    ...[first, second].flatMap(answer => [
      { ...third, run_id: answer.run_id, event_id: answer.event_id },
      { ...answer, event_id: "repeated-locator" },
    ]),
  ]) assert.equal(store.addAnswerSnapshots(thread, [second, invalid]), false);
  assert.equal(store.addAnswerSnapshots(thread, []), false);
  const four = [second, third, answerSnapshot("fourth"), answerSnapshot("fifth")];
  assert.equal(store.addAnswerSnapshots(thread, four), false);
  assert.equal(store.addAnswerSnapshots(composerDraftKey("workspace", "agent", "other"), four), false);
  assert.equal(changes, 0);
  assert.equal(store.read(thread), before);
  assert.equal(contents.get(thread), saved);
  assert.ok(fixture().store.addAnswerSnapshots(thread, four));
});

test("pending or failed citation previews block adding answers until resolved", () => {
  const { store } = fixture();
  const answer = answerSnapshot("new");
  store.addCitation(thread, { run_id: "old", event_id: "old" });
  const pending = store.read(thread);
  assert.equal(store.addAnswerSnapshots(thread, [answer]), false);
  assert.equal(store.read(thread), pending);
  store.resolveCitation(thread, pending.citations[0]!, null);
  const failed = store.read(thread);
  assert.equal(store.addAnswerSnapshots(thread, [answer]), false);
  assert.equal(store.read(thread), failed);
});

test("a guidance target persists by ID alone before typing and stays with its conversation", () => {
  const { store, contents, reload } = fixture();
  const destination = { taskId: "task", stepId: "step", title: "private title" };
  assert.ok(store.setGuidanceTarget(thread, destination));
  assert.doesNotMatch(contents.get(thread)!, /private title/);
  const restored = reload();
  assert.deepEqual(restored.read(thread).guidanceTarget, { taskId: "task", stepId: "step" });
  assert.equal(restored.read(key).guidanceTarget, null);
  restored.writeText(thread, "instruction");
  restored.writeText(thread, "");
  assert.deepEqual(reload().read(thread).guidanceTarget, restored.read(thread).guidanceTarget);
  restored.setGuidanceTarget(thread, null);
  assert.equal(contents.has(thread), false);
});

test("accepting guidance requires the submitted text and destination to still match", () => {
  const { store, reload } = fixture();
  store.writeText(thread, "instruction");
  store.setAttachmentNames(thread, ["report.pdf"]);
  const target = { taskId: "task", stepId: "first" };
  for (const next of [target, { ...target, taskId: "other" }, { taskId: "other", stepId: "second" }, null]) {
    const revision = store.read(thread).revision;
    store.setGuidanceTarget(thread, next);
    assert.equal(store.acceptText(thread, revision), false);
    const draft = store.read(thread);
    store.setGuidanceTarget(thread, next);
    assert.equal(store.read(thread), draft);
    assert.equal(draft.text, "instruction");
    assert.deepEqual(reload().read(thread).guidanceTarget, next);
  }
  store.setGuidanceTarget(thread, target);
  const revision = store.read(thread).revision;
  store.writeText(thread, "new instruction");
  assert.equal(store.acceptText(thread, revision), false);
  assert.deepEqual(reload().read(thread).guidanceTarget, target);
  assert.ok(store.acceptText(thread, store.read(thread).revision));
  const restored = reload().read(thread);
  assert.equal(restored.guidanceTarget, null);
  assert.equal(restored.text, "");
  assert.deepEqual(restored.missingSources, ["report.pdf"]);
});

test("damaged guidance targets never restore as ordinary messages", () => {
  const { contents, reload } = fixture();
  const draft = { text: "instruction", sources: [], mode: "chat" };
  contents.set(thread, JSON.stringify(draft));
  assert.equal(reload().read(thread).guidanceTarget, null);
  for (const guidanceTarget of [false, "bad", {}, { taskId: "task", stepId: 3 }, { taskId: " ", stepId: "step" }]) {
    contents.set(thread, JSON.stringify({ ...draft, guidanceTarget }));
    const restored = reload();
    const target = restored.read(thread).guidanceTarget;
    assert.ok(target && (!target.taskId || !target.stepId));
    assert.equal(restored.read(thread).text, draft.text);
    restored.writeText(thread, "edited");
    assert.deepEqual(reload().read(thread).guidanceTarget, target);
    restored.setGuidanceTarget(thread, null);
    assert.equal(reload().read(thread).text, "edited");
    assert.equal(reload().read(thread).guidanceTarget, null);
  }
});

test("question revision and step guidance cannot take over one another's drafts", () => {
  const { store } = fixture();
  const target = { taskId: "task", stepId: "step" };
  const question = { runId: "run", originalText: "question" };
  store.writeText(thread, "instruction");
  store.setGuidanceTarget(thread, target);
  assert.equal(store.beginQuestionRevision(thread, question), false);
  assert.equal(store.read(thread).text, "instruction");
  store.setGuidanceTarget(thread, null);
  assert.ok(store.beginQuestionRevision(thread, question));
  assert.equal(store.setGuidanceTarget(thread, target), false);
  assert.equal(store.read(thread).text, "question");
  assert.equal(store.read(thread).guidanceTarget, null);
});

test("correcting a quoted reply replaces only its verified row and requires a durable draft", () => {
  const contents = new Map<string, string>();
  let blocked = false;
  const storage = () => ({
    getItem: (k: string) => contents.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (blocked) throw new Error("quota");
      contents.set(k, v);
    },
    removeItem: (k: string) => { contents.delete(k); },
  });
  const store = createComposerDraftStore(storage);
  const original = { type: "message_reference" as const, role: "assistant" as const, thread_id: "thread", run_id: "old",
    start: 0, end: 2, excerpt: "旧答", thread_title: "Title", created_at: "2026-12-02T08:00:00Z" };
  const revised = { ...original, run_id: "new", start: 3, end: 6, excerpt: "🌿新答" };
  const other = { ...original, run_id: "other" };
  store.writeText(thread, "Keep me");
  store.stageVerifiedMessages(thread, [original, other]);
  const before = store.read(thread);
  const [row, sibling] = before.messages;
  const saved = contents.get(thread);
  let published = 0;
  store.subscribe(() => { published++; });
  assert.equal(store.replaceMessage(thread, row!, revised), false);
  for (const invalid of [original, other, { ...revised, thread_id: "different" },
    { ...revised, role: "user" as const }, { ...revised, end: 7 }, { ...revised, created_at: "invalid" }]) {
    assert.equal(store.replaceMessage(thread, row!, invalid, "correction"), false);
  }
  blocked = true;
  assert.equal(store.replaceMessage(thread, row!, revised, "correction"), false);
  assert.equal(store.read(thread), before);
  assert.equal(contents.get(thread), saved);
  assert.equal(published, 0);
  blocked = false;
  store.writeText(thread, "Edited during verification");
  assert.equal(store.replaceMessage(thread, row!, revised, "correction"), true);
  assert.equal(store.replaceMessage(thread, row!, { ...revised, start: 4, end: 7 }, "correction"), false);
  assert.equal(published, 2);
  const after = store.read(thread);
  assert.equal(after.messages[0]!.rowId, row!.rowId);
  assert.equal(after.messages[0]!.snapshot, revised);
  assert.equal(after.messages[1], sibling);
  assert.doesNotMatch(contents.get(thread)!, /旧答|新答|Title/);
  const restored = createComposerDraftStore(storage).read(thread);
  assert.equal(restored.text, "Edited during verification");
  assert.deepEqual(restored.messages.map(item => item.pointer), after.messages.map(item => item.pointer));
  store.stageVerifiedMessage(key, original);
  assert.equal(store.replaceMessage(key, store.read(key).messages[0]!, revised, "correction"), false);
});

test("a correction in a different chat needs an exact current lookup even for an unsent chat", () => {
  const { store, contents, reload } = fixture();
  const original = { type: "message_reference" as const, role: "assistant" as const, thread_id: "source", run_id: "A",
    start: 8, end: 10, excerpt: "两点", thread_title: "周末安排", created_at: "2026-12-02T08:00:00Z" };
  const revised = { ...original, run_id: "B", excerpt: "四点", created_at: "2026-12-02T08:05:00Z" };
  const hit = { run_id: "B", created_at: revised.created_at, start: 8, end: 9, instruction: "改到下午四点" };
  const lookup = { reference: original, corrections: [hit] };
  for (const destination of [key, thread]) {
    store.writeText(destination, "Keep my text");
    store.stageVerifiedMessage(destination, original);
    const before = store.read(destination);
    const [row] = before.messages;
    for (const stale of [
      { ...lookup, corrections: [] }, { ...lookup, reference: { ...original, thread_id: "another" } },
      { ...lookup, reference: { ...original, start: 1, end: 3 } },
      { ...lookup, corrections: [{ ...hit, instruction: "changed" }] },
      { ...lookup, corrections: [{ ...hit, start: 7 }] },
      { ...lookup, corrections: [{ ...hit, created_at: original.created_at }] },
    ]) {
      assert.equal(store.replaceMessage(destination, row!, revised, { lookup: stale, hit }), false);
    }
    for (const changed of [{ thread_id: "other" }, { run_id: "other" }, { role: "user" as const }]) {
      assert.equal(store.replaceMessage(destination, row!, { ...revised, ...changed }, { lookup, hit }), false);
    }
    assert.equal(store.read(destination), before);
    assert.equal(store.replaceMessage(destination, row!, revised, { lookup, hit }), true);
    assert.equal(store.read(destination).messages[0]?.rowId, row?.rowId);
    assert.equal(store.read(destination).messages[0]?.snapshot, revised);
    assert.equal(store.replaceMessage(destination, row!, revised, { lookup, hit }), false);
    assert.doesNotMatch(contents.get(destination)!, /两点|四点|周末安排/);
    const restored = reload().read(destination);
    assert.equal(restored.text, "Keep my text");
    assert.deepEqual(restored.messages.map(m => m.pointer), [
      { thread_id: "source", run_id: "B", role: "assistant", start: 8, end: 10 },
    ]);
  }
});
