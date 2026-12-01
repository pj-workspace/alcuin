import assert from "node:assert/strict";
import test from "node:test";
import type { AttachmentResource } from "@alcuin/contracts";
import { createImageGenerationStore, emptyImageSession, imageEditScope, imageGenerationScope } from "./image-generation-store.ts";

const draft = imageGenerationScope("workspace", "agent", null);
const thread = imageGenerationScope("workspace", "agent", "thread");
function image(id: string, prompt = "private original description"): AttachmentResource {
  return {
    id, name: id + ".jpg", kind: "image", status: "ready", workspace_id: "workspace",
    media_type: "image/jpeg", size_bytes: 10, created_at: "", expires_at: "",
    generation: { provider: "openai", model: "image-model", prompt },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => { resolve = accept; reject = fail; });
  return { promise, resolve, reject };
}

function harness() {
  const disk = new Map<string, string>();
  const requests: string[] = [];
  const restores: string[] = [];
  let generation = deferred<AttachmentResource>();
  let recovery = deferred<AttachmentResource>();
  const open = () => createImageGenerationStore({
    storage: () => ({ getItem: key => disk.get(key) ?? null, setItem: (key, id) => { disk.set(key, id); }, removeItem: key => { disk.delete(key); } }),
    generate: prompt => { requests.push(prompt); return generation.promise; },
    restore: id => { restores.push(id); return recovery.promise; },
    unavailable: error => error instanceof Error && error.message === "deleted",
  });
  return { open, disk, requests, restores, get generation() { return generation; }, get recovery() { return recovery; },
    nextGeneration() { generation = deferred(); }, nextRecovery() { recovery = deferred(); } };
}

test("concurrent generate and restore calls are coalesced and recovery never submits a new generation", async () => {
  const h = harness();
  const store = h.open();
  store.edit(draft, "  private original description  ");
  const active = store.generate(draft);
  store.edit(draft, "must not replace locked prompt");
  await store.generate(draft);
  assert.equal(store.read(draft).phase, "generating");
  assert.deepEqual(h.requests, ["private original description"]);
  assert.equal(h.disk.size, 0);
  h.generation.resolve(image("first"));
  await active;
  await store.generate(draft);
  assert.deepEqual([...h.disk.values()], ["first"]);
  const reopened = h.open();
  assert.equal(reopened.read(draft).phase, "restoring");
  const restoring = reopened.restore(draft);
  await reopened.restore(draft);
  await reopened.generate(draft);
  assert.deepEqual(h.restores, ["first"]);
  h.recovery.resolve(image("first"));
  await restoring;
  assert.equal(reopened.read(draft).prompt, "private original description");
  assert.equal(reopened.read(draft).phase, "ready");
  assert.equal(h.requests.length, 1);
  assert.doesNotMatch(JSON.stringify([...h.disk]), /private original description|image-model/);
});

test("failed replacement preserves its original attachment and explicit retry replaces it", async () => {
  const h = harness();
  const store = h.open();
  store.edit(draft, "original");
  h.generation.resolve(image("first", "original"));
  await store.generate(draft);
  store.edit(draft, "replacement");
  h.nextGeneration(); h.generation.reject(new Error("offline"));
  await store.generate(draft);
  assert.equal(store.read(draft).error, "generation");
  assert.equal(store.read(draft).prompt, "replacement");
  assert.equal(store.read(draft).image?.id, "first");
  assert.deepEqual([...h.disk.values()], ["first"]);
  store.showResult(draft);
  assert.equal(store.read(draft).phase, "ready");
  store.edit(draft, "replacement");
  h.nextGeneration(); h.generation.resolve(image("second", "replacement"));
  await store.generate(draft);
  assert.deepEqual([...h.disk.values()], ["second"]);
  store.consume(draft, "first");
  assert.equal(store.read(draft).image?.id, "second");
});

test("pending generation follows new-thread promotion and consumption clears only its destination", async () => {
  const h = harness();
  const store = h.open();
  store.edit(draft, "first thread prompt");
  const pending = store.generate(draft);
  store.promote(draft, thread);
  store.edit(draft, "another draft");
  h.generation.resolve(image("promoted"));
  await pending;
  assert.equal(store.read(draft).prompt, "another draft");
  assert.equal(store.read(thread).image?.id, "promoted");
  assert.equal(h.open().read(thread).savedId, "promoted");
  assert.equal(h.open().read(draft), emptyImageSession);
  store.promote(draft, thread);
  assert.equal(store.read(thread).image?.id, "promoted");
  store.consume(thread, "promoted");
  assert.equal(store.read(thread), emptyImageSession);
  assert.equal(store.read(draft).prompt, "another draft");
  assert.equal(h.disk.size, 0);
});

test("retryable recovery retains identity through promotion, deletion clears it, and no generation is issued", async () => {
  const h = harness();
  const original = h.open();
  original.edit(draft, "private");
  h.generation.resolve(image("saved"));
  await original.generate(draft);
  const store = h.open();
  const recovering = store.restore(draft);
  store.promote(draft, thread);
  h.recovery.reject(new Error("offline"));
  await recovering;
  assert.equal(store.read(thread).error, "recovery");
  assert.equal(h.open().read(draft), emptyImageSession);
  assert.equal(h.open().read(thread).savedId, "saved");
  h.nextRecovery(); h.recovery.reject(new Error("deleted"));
  await store.restore(thread);
  assert.equal(store.read(thread).error, "unavailable");
  assert.deepEqual(h.restores, ["saved", "saved"]);
  assert.equal(h.requests.length, 1);
  assert.equal(h.disk.size, 0);
});

test("recovery discards wrong-workspace and ordinary uploads without exposing their descriptions", async () => {
  for (const unsafe of [{ ...image("saved"), workspace_id: "other" }, { ...image("saved"), generation: null }, image("other-id")]) {
    const h = harness();
    const original = h.open();
    original.edit(draft, "private");
    h.generation.resolve(image("saved"));
    await original.generate(draft);
    const store = h.open();
    h.recovery.resolve(unsafe);
    await store.restore(draft);
    assert.equal(store.read(draft).error, "unavailable");
    assert.equal(store.read(draft).image, null);
    assert.equal(store.read(draft).prompt, "");
    assert.equal(h.disk.size, 0);
  }
});

test("edits, new generations and edits of another source cannot replace each other's saved results", async () => {
  const h = harness();
  const store = h.open();
  const scope = imageEditScope("workspace", "thread", "a");
  const other = imageEditScope("workspace", "thread", "b");
  const source = { attachment_id: "a", thread_id: "thread", name: "Original.jpg", sha256: "a".repeat(64) };
  const result = image("edited", "Make the cup white");
  result.generation = { ...result.generation!, source };
  store.edit(scope, "Make the cup white");
  h.generation.resolve(result);
  await store.generate(scope);
  assert.equal(store.read(scope).image?.id, "edited");
  assert.equal(store.read(other), emptyImageSession);
  assert.equal(store.read(thread), emptyImageSession);
  assert.deepEqual([...h.disk.values()], ["edited"]);

  const reopened = h.open();
  h.recovery.resolve({ ...result, generation: { ...result.generation, source: { ...source, attachment_id: "b" } } });
  await reopened.restore(scope);
  assert.equal(reopened.read(scope).error, "unavailable");
  assert.equal(reopened.read(scope).image, null);
  assert.equal(reopened.read(scope).prompt, "");
  assert.equal(h.disk.size, 0);

  h.nextGeneration();
  h.generation.resolve(result);
  store.edit(other, "edit a different picture");
  await store.generate(other);
  assert.equal(store.read(other).error, "generation");
  assert.equal(store.read(other).image, null);
});
