import assert from "node:assert/strict";
import test from "node:test";
import { createQuestionDraftCipher } from "../questions/question-draft-crypto.ts";
import { createDraftCipher } from "../shared/draft-crypto.ts";
import { createPlanDraftStore, sensitivePlanText } from "./plan-draft-store.ts";

const key = "alcuin:plan:v1:workspace/thread/agent";

function setup(cipher: ReturnType<typeof createDraftCipher>) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (name: string) => data.get(name) ?? null,
    setItem: (name: string, value: string) => { data.set(name, value); },
    removeItem: (name: string) => { data.delete(name); },
  };
  const reload = () => createPlanDraftStore(() => storage, cipher);
  return { data, storage, reload, store: reload() };
}

function saved(store: ReturnType<typeof createPlanDraftStore>) {
  return new Promise<void>(resolve => {
    const check = () => {
      if (store.read(key).persistence !== "saving") { stop(); resolve(); }
    };
    const stop = store.subscribe(check);
    check();
  });
}

test("large plans use authenticated ciphertext bound to the complete key, keeping question limits", async () => {
  const tab = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const { store, reload, data } = setup(createDraftCipher(async () => tab));
  const text = JSON.stringify({ goal: "设计评审".repeat(40_000) });
  store.write(key, text);
  assert.deepEqual(store.read(key), { text, persistence: "saving" });
  await saved(store);
  const stored = data.get(key)!;
  // The four letters "goal" can occur at random in a large Base64 payload.
  // Verify the complete envelope and authenticate it independently of restore.
  assert.match(stored, /^e1\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]+={0,2}$/);
  assert.doesNotMatch(stored, /"goal"|评审/);
  const [, nonce, payload] = stored.split(".");
  const bytes = Buffer.from(payload, "base64");
  assert.equal(bytes.length, Buffer.byteLength(text) + 16);
  const plaintext = await crypto.subtle.decrypt({
    name: "AES-GCM", iv: Buffer.from(nonce, "base64"), additionalData: new TextEncoder().encode(key),
  }, tab, bytes);
  assert.equal(new TextDecoder().decode(plaintext), text);
  await assert.rejects(createQuestionDraftCipher(async () => tab).decrypt(key, stored));
  const fresh = reload();
  await fresh.restore(key);
  assert.deepEqual(fresh.read(key), { text, persistence: "session" });
  const other = key + "-other";
  data.set(other, stored);
  await fresh.restore(other);
  assert.deepEqual(fresh.read(other), { text: null, persistence: "unavailable" });
  assert.equal(data.get(other), stored);
});

test("reads are pure, absent snapshots are stable and duplicate restores share decryption", async () => {
  let decryptions = 0;
  const { store, storage, data } = setup({
    decrypt: async () => { decryptions++; return "restored"; },
    encrypt: async () => "e1.example",
  });
  let reads = 0;
  storage.getItem = name => { reads++; return data.get(name) ?? null; };
  assert.equal(store.read(key), store.read(null));
  assert.equal(reads, 0);
  let changes = 0;
  const stop = store.subscribe(() => { changes++; });
  await store.restore(key);
  assert.equal(changes, 0);
  data.set(key, "e1.example");
  const pending = store.restore(key);
  assert.equal(store.read(key).persistence, "loading");
  assert.equal(store.restore(key), pending);
  await pending;
  const snapshot = store.read(key);
  await store.restore(key);
  assert.equal(snapshot, store.read(key));
  assert.equal(decryptions, 1);
  assert.equal(changes, 2);
  stop();
  store.clear(key);
  assert.equal(changes, 2);
  assert.equal(store.read(key), store.read(null));
});

test("writes remove old copies synchronously and late saves cannot overwrite newer saves or clears", async () => {
  const queue: ((value: string) => void)[] = [];
  const { store, data } = setup({
    encrypt: () => new Promise(resolve => queue.push(resolve)),
    decrypt: async () => "old",
  });
  data.set(key, "e1.old");
  store.write(key, "first");
  assert.equal(data.size, 0);
  store.write(key, "second");
  queue[1]("e1.second");
  await saved(store);
  queue[0]("e1.first");
  await Promise.resolve();
  assert.equal(data.get(key), "e1.second");
  store.write(key, "third");
  store.clear(key);
  queue[2]("e1.third");
  await Promise.resolve();
  assert.equal(data.size, 0);
  assert.equal(store.read(key).persistence, "empty");
});

test("sensitive fields invalidate pending restores and saves without encrypting the new value", async () => {
  const { store, data } = setup({
    encrypt: async () => "e1.old",
    decrypt: async () => "old",
  });
  for (const value of ["password: example", "密钥是示例", "ghp_example", "Bearer example", "https://user:pass@example.org"]) {
    assert.equal(sensitivePlanText(value), true);
  }
  assert.equal(sensitivePlanText("token usage report"), false);
  assert.equal(sensitivePlanText("x".repeat(150_000)), false);
  data.set(key, "e1.old");
  const pending = store.restore(key);
  store.write(key, "sensitive", true);
  await pending;
  assert.deepEqual(store.read(key), { text: "sensitive", persistence: "memory" });
  store.write(key, "normal");
  store.write(key, "new", true);
  await Promise.resolve();
  assert.equal(data.size, 0);
  assert.equal(store.read(key).text, "new");
  store.clear(key);
  data.set(key, "e1.old");
  const reading = store.restore(key);
  store.clear(key);
  await reading;
  assert.equal(store.read(key).persistence, "empty");
});

test("decryption can retry, quota and blocked storage preserve edits, failed removal prevents stale restores", async () => {
  let blocked = true;
  const { store, storage, data } = setup({
    encrypt: async () => "e1.new",
    decrypt: async () => {
      if (blocked) throw new Error("locked");
      return "original";
    },
  });
  data.set(key, "e1.original");
  await store.restore(key);
  assert.equal(store.read(key).persistence, "unavailable");
  assert.equal(data.get(key), "e1.original");
  blocked = false;
  await store.restore(key);
  assert.equal(store.read(key).text, "original");
  storage.setItem = () => { throw new Error("quota"); };
  store.write(key, "edited");
  await saved(store);
  assert.deepEqual(store.read(key), { text: "edited", persistence: "memory" });
  assert.equal(data.size, 0);

  const restricted = createPlanDraftStore(() => {
    if (blocked) throw new Error("blocked");
    return storage;
  });
  data.set(key, "e1.stale");
  blocked = true;
  await restricted.restore(key);
  assert.equal(restricted.read(key).persistence, "unavailable");
  restricted.write(key, "edited");
  assert.deepEqual(restricted.read(key), { text: "edited", persistence: "memory" });
  restricted.clear(key);
  blocked = false;
  await restricted.restore(key);
  assert.equal(restricted.read(key).persistence, "empty");
  assert.equal(data.size, 0);
});
