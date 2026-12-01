import assert from "node:assert/strict";
import test from "node:test";
import { createQuestionDraftStore, EMPTY_QUESTION_DRAFT } from "./question-draft.ts";

import { createQuestionDraftCipher } from "./question-draft-crypto.ts";

const scope = { workspaceId: "ws", threadId: "th", runId: "run", inputId: "input" };
const record = { id: "input", question: "Which audience?", options: ["Engineering", "Product"] };

function setup(cipher?: ReturnType<typeof createQuestionDraftCipher>) {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
  const reload = () => createQuestionDraftStore(() => storage, cipher);
  return { data, reload, store: reload() };
}

test("only the selected index survives reload, restricted to the full question identity", () => {
  const { data, reload, store } = setup();
  store.write(scope, record, "Product", "option");
  assert.deepEqual([...data.values()], ["1"]);
  assert.equal(reload().read(scope, record).answer, "Product");
  for (const key of Object.keys(scope) as (keyof typeof scope)[]) {
    const other = { ...scope, [key]: "different" };
    assert.equal(reload().read(other, { ...record, id: other.inputId }), EMPTY_QUESTION_DRAFT);
  }
  assert.equal(store.read(scope, { ...record, id: "different" }), EMPTY_QUESTION_DRAFT);
  store.clear(scope);
  assert.equal(reload().read(scope, record), EMPTY_QUESTION_DRAFT);
});

test("sensitive text, prompts and options stay in memory and invalidate previous stored choices", () => {
  const { store, reload, data } = setup();
  for (const [prompt, answer, source] of [
    [record, "ordinary-looking-password", "typed"],
    [record, "Bearer example", "typed"],
    [record, "Password: hunter2", "typed"],
    [record, "密码是1234", "typed"],
    [{ ...record, question: "请输入密钥" }, "Product", "option"],
    [{ ...record, options: ["ghp_012345678901234567890123456"] }, "ghp_012345678901234567890123456", "option"],
  ] satisfies [typeof record, string, "typed" | "option"][]) {
    store.write(scope, record, "Engineering", "option");
    store.write(scope, prompt, answer, source);
    assert.equal(data.size, 0);
    assert.equal(store.read(scope, prompt).persistence, "memory");
    assert.equal(store.read(scope, prompt).answer, answer);
    assert.equal(reload().read(scope, prompt), EMPTY_QUESTION_DRAFT);
  }
});

test("unavailable storage preserves edits, revision guards and scoped subscriptions", () => {
  const store = createQuestionDraftStore(() => { throw new Error("blocked"); });
  let changes = 0;
  const unsubscribe = store.subscribe(scope, () => { changes++; });
  store.write(scope, record, "Product", "option");
  const old = store.read(scope, record);
  store.clear(scope, old.revision);
  store.write(scope, record, "Product", "option");
  store.clear(scope, old.revision);
  assert.equal(store.read(scope, record).answer, "Product");
  assert.equal(changes, 3);
  unsubscribe();
  store.clear(scope);
  assert.equal(changes, 3);
});

test("invalid identities and corrupt or oversized data cannot restore an answer", () => {
  const { store, reload, data } = setup();
  store.write({ ...scope, workspaceId: "" }, record, "Product", "option");
  assert.equal(data.size, 0);
  for (const invalid of ["2", '{"answer":"payload"}', "-1", "0".repeat(40_000)]) {
    store.write(scope, record, "Product", "option");
    data.set([...data.keys()][0], invalid);
    assert.equal(reload().read(scope, record), EMPTY_QUESTION_DRAFT);
    assert.equal(data.size, 0);
  }
  store.write(scope, record, "x".repeat(4001));
  assert.equal(store.read(scope, record), EMPTY_QUESTION_DRAFT);
});

function settled(store: ReturnType<typeof createQuestionDraftStore>, prompt = record, otherScope = scope) {
  return new Promise<void>(resolve => {
    const stop = store.subscribe(otherScope, () => {
      if (store.read(otherScope, prompt).persistence !== "pending") { stop(); resolve(); }
    });
    if (store.read(otherScope, prompt).persistence !== "pending") { stop(); resolve(); }
  });
}

test("free text reloads from authenticated ciphertext bound to the question scope", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const { store, reload, data } = setup(createQuestionDraftCipher(async () => key));
  const answer = "请分两次发给设计团队。";
  store.write(scope, record, answer);
  await settled(store);
  const [[name, stored]] = data;
  assert.match(stored, /^e1\./);
  assert.doesNotMatch(stored, /请分两次|Which audience|Engineering/);
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, answer);
  const other = { ...scope, runId: "other" };
  const otherKey = name.replace('"run"', '"other"');
  data.set(otherKey, stored);
  await settled(fresh, record, other);
  assert.equal(fresh.read(other, record).persistence, "unavailable");
  assert.equal(fresh.read(other, record).answer, "");
  assert.equal(data.get(otherKey), stored);
  assert.equal(data.get(name), stored);
});

test("pending encryption and decryption cannot resurrect cleared or replaced drafts", async () => {
  let completeWrite!: (value: string) => void;
  let completeRead!: (value: string) => void;
  const { store, reload, data } = setup({
    encrypt: () => new Promise(resolve => { completeWrite = resolve; }),
    decrypt: () => new Promise(resolve => { completeRead = resolve; }),
  });
  store.write(scope, record, "first");
  store.clear(scope);
  completeWrite("e1.stale");
  await Promise.resolve();
  assert.equal(data.size, 0);
  store.write(scope, record, "restore");
  completeWrite("e1.ciphertext");
  await settled(store);
  const fresh = reload();
  assert.equal(fresh.read(scope, record).persistence, "pending");
  fresh.write(scope, record, "Product", "option");
  completeRead("restore");
  await Promise.resolve();
  assert.equal(fresh.read(scope, record).answer, "Product");
  assert.deepEqual([...data.values()], ["1"]);
});

test("unavailable crypto and quota fail safely without writing plaintext", async () => {
  const cipher = createQuestionDraftCipher(async () => { throw new Error("key storage disabled"); });
  const { store, data } = setup(cipher);
  store.write(scope, record, "Project team");
  await settled(store);
  assert.equal(data.size, 0);
  assert.equal(store.read(scope, record).persistence, "memory");
  const noQuota = createQuestionDraftStore(() => ({
    getItem: () => null, removeItem: () => {}, setItem: () => { throw new Error("quota"); },
  }), { encrypt: async () => "e1.ciphertext", decrypt: async () => "" });
  noQuota.write(scope, record, "Project team");
  await settled(noQuota);
  assert.equal(noQuota.read(scope, record).answer, "Project team");
  assert.equal(noQuota.read(scope, record).persistence, "memory");
});

test("ordinary edits retain the last successful save until the next atomic write", async () => {
  let finish!: (ciphertext: string) => void;
  const { store, reload, data } = setup({
    encrypt: () => new Promise(resolve => { finish = resolve; }),
    decrypt: async () => "token usage report",
  });
  store.write(scope, record, "Engineering", "option");
  store.write(scope, record, "token usage report");
  assert.equal(reload().read(scope, record).answer, "Engineering");
  finish("e1.first");
  await settled(store);
  store.write(scope, record, "密码管理培训面向销售");
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, "token usage report");
  finish("e1.second");
  await settled(store);
  assert.deepEqual([...data.values()], ["e1.second"]);
  store.write(scope, record, "Password: my-secret");
  assert.equal(data.size, 0);
});

test("temporary decryption failures preserve ciphertext for retry or explicit discard", async () => {
  let blocked = true;
  const { store, reload, data } = setup({
    encrypt: async () => "e1.stored",
    decrypt: async () => {
      if (blocked) throw new Error("Storage temporarily unavailable");
      return "Project details";
    },
  });
  store.write(scope, record, "Project details");
  await settled(store);
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).persistence, "unavailable");
  assert.equal(fresh.read(scope, record).answer, "");
  assert.deepEqual([...data.values()], ["e1.stored"]);
  blocked = false;
  fresh.retry(scope, record);
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, "Project details");
  blocked = true;
  const another = reload();
  await settled(another);
  another.clear(scope);
  another.retry(scope, record);
  assert.equal(another.read(scope, record), EMPTY_QUESTION_DRAFT);
  assert.equal(data.size, 0);
});
