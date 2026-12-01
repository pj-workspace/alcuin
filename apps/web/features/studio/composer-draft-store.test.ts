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
