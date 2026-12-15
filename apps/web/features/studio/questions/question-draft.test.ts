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

test("draft presence follows scoped subscriptions and prefers live edits to an older session choice", () => {
  const { store, reload } = setup();
  const changes: boolean[] = [];
  const stop = store.subscribe(scope, () => changes.push(store.hasDraft(scope)));
  assert.equal(store.hasDraft(scope), false);
  store.write(scope, record, "Engineering", "option");
  const fresh = reload();
  assert.equal(fresh.hasDraft(scope), true);
  for (const field of Object.keys(scope) as (keyof typeof scope)[]) {
    const other = { ...scope, [field]: "other" };
    assert.equal(store.hasDraft(other), false);
    assert.equal(fresh.hasDraft(other), false);
  }
  store.write(scope, record, "  \n");
  assert.equal(fresh.hasDraft(scope), true);
  store.setPassage(scope, record, step);
  store.clear(scope);
  stop();
  assert.deepEqual(changes, [true, false, true, false]);
  assert.equal(fresh.hasDraft(scope), false);
});

test("presence checks only inspect stored envelopes without decrypting, caching or changing them", async () => {
  const { store, data } = await encryptedSetup();
  store.write(scope, record, "Project team");
  await settled(store);
  const [[key, text]] = data;
  store.setPassage(scope, record, step);
  await settled(store);
  const quoted = data.get(key)!;
  let decryptions = 0;
  let mutations = 0;
  const fresh = createQuestionDraftStore(() => ({
    getItem: name => data.get(name) ?? null,
    setItem: () => { mutations++; }, removeItem: () => { mutations++; },
  }), {
    encrypt: async () => "",
    decrypt: async () => { decryptions++; throw new Error("expired"); },
  });
  for (const value of [text, quoted, "0", "4"]) {
    data.set(key, value);
    assert.equal(fresh.hasDraft(scope), true);
  }
  for (const value of ["", "5", "00", "plain text", "e1.invalid", "q2.e1.invalid", text.slice(0, -1),
    "e1.abcdefghijklmnop.AAAA", text + "A".repeat(22000), quoted + "A".repeat(65536)]) {
    data.set(key, value);
    assert.equal(fresh.hasDraft(scope), false);
  }
  assert.equal(decryptions, 0);
  assert.equal(mutations, 0);
  data.set(key, quoted);
  assert.equal(fresh.read(scope, record).restoring, true);
  assert.equal(fresh.hasDraft(scope), true);
  await settled(fresh);
  assert.equal(decryptions, 1);
  assert.equal(fresh.hasDraft(scope), false);
  assert.equal(mutations, 0);
});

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
  assert.equal(store.hasDraft(scope), false);
  let changes = 0;
  const unsubscribe = store.subscribe(scope, () => { changes++; });
  store.write(scope, record, "Product", "option");
  const old = store.read(scope, record);
  assert.equal(store.hasDraft(scope), true);
  store.clear(scope, old.revision);
  assert.equal(store.hasDraft(scope), false);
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

const step = {
  type: "message_reference", thread_id: scope.threadId, run_id: "previous", role: "assistant",
  start: 10, end: 13, excerpt: "原🌙文", thread_title: "Task", created_at: "2026-12-01T00:00:00Z",
} as const;

async function encryptedSetup() {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  return setup(createQuestionDraftCipher(async () => key));
}

test("a single encrypted step survives reload, replacement and answer edits, including an empty answer", async () => {
  const { data, reload, store } = await encryptedSetup();
  assert.equal(store.setPassage(scope, record, step), true);
  await settled(store);
  const [[key, saved]] = data;
  assert.match(saved, /^q2\.e1\./);
  assert.doesNotMatch(key + saved, /Which audience|原🌙文|previous|Task/);
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, "");
  assert.deepEqual(fresh.read(scope, record).passage, step);
  fresh.write(scope, record, "同意");
  const previous = fresh.read(scope, record);
  assert.deepEqual(previous.passage, step);
  const replacement = { ...step, run_id: "earlier", excerpt: "新原文" };
  fresh.setPassage(scope, record, replacement);
  fresh.clear(scope, previous.revision);
  await settled(fresh);
  const again = reload();
  await settled(again);
  assert.equal(again.read(scope, record).answer, "同意");
  assert.deepEqual(again.read(scope, record).passage, replacement);
  again.setPassage(scope, record, null);
  await settled(again);
  const answerOnly = reload();
  await settled(answerOnly);
  assert.equal(answerOnly.read(scope, record).answer, "同意");
  assert.ok(!answerOnly.read(scope, record).passage);
  answerOnly.setPassage(scope, record, step);
  answerOnly.write(scope, record, "");
  assert.deepEqual(answerOnly.read(scope, record).passage, step);
  answerOnly.setPassage(scope, record, null);
  assert.equal(answerOnly.read(scope, record), EMPTY_QUESTION_DRAFT);
  assert.equal(data.size, 0);
});

test("options stay selected across attachments and removal restores index-only storage", async () => {
  const { data, reload, store } = await encryptedSetup();
  store.write(scope, record, "Product", "option");
  store.setPassage(scope, record, step);
  assert.equal(store.read(scope, record).answer, "Product");
  store.write(scope, record, "Engineering", "option");
  await settled(store);
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, "Engineering");
  assert.deepEqual(fresh.read(scope, record).passage, step);
  fresh.setPassage(scope, record, null);
  assert.deepEqual([...data.values()], ["0"]);
  fresh.clear(scope);
  assert.equal(data.size, 0);
});

test("encrypted step drafts reject stale prompts, invalid sources, and replay in another scope", async () => {
  const { data, reload, store } = await encryptedSetup();
  for (const change of [{ thread_id: "other" }, { run_id: scope.runId }, { role: "user" as const },
    { end: 14 }, { excerpt: " ".repeat(3) }, { start: -1 }]) {
    assert.equal(store.setPassage(scope, record, { ...step, ...change }), false);
  }
  assert.equal(store.setPassage(scope, { ...record, state: "answered" }, step), false);
  assert.equal(store.setPassage(scope, { ...record, id: "other" }, step), false);
  assert.equal(data.size, 0);
  store.setPassage(scope, record, step);
  await settled(store);
  const [[key, value]] = data;
  for (const field of Object.keys(scope) as (keyof typeof scope)[]) {
    const other = { ...scope, [field]: "other" };
    const otherPrompt = { ...record, id: other.inputId };
    assert.equal(store.read(other, otherPrompt), EMPTY_QUESTION_DRAFT);
    data.set(key.replace(JSON.stringify(scope[field]), '"other"'), value);
    const fresh = reload();
    await settled(fresh, otherPrompt, other);
    assert.equal(fresh.read(other, otherPrompt).persistence, "unavailable");
    assert.equal(fresh.setPassage(other, otherPrompt, step), false);
  }
  const changed = { ...record, question: "New question?" };
  assert.equal(store.setPassage(scope, changed, null), false);
  assert.deepEqual(store.read(scope, record).passage, step);
  const fresh = reload();
  await settled(fresh, changed);
  assert.equal(fresh.read(scope, changed).persistence, "unavailable");
  assert.equal(store.read(scope, changed), EMPTY_QUESTION_DRAFT);
});

test("step edits never overwrite an answer being restored, and cleared quotes cannot return", async () => {
  const { reload, store, data } = await encryptedSetup();
  store.write(scope, record, "恢复原有内容");
  await settled(store);
  const fresh = reload();
  assert.equal(fresh.setPassage(scope, record, step), false);
  assert.equal(fresh.read(scope, record).restoring, true);
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, "恢复原有内容");
  fresh.setPassage(scope, record, step);
  await settled(fresh);
  const again = reload();
  again.write(scope, record, "too early");
  assert.equal(again.setPassage(scope, record, null), false);
  await settled(again);
  assert.equal(again.read(scope, record).answer, "恢复原有内容");
  assert.deepEqual(again.read(scope, record).passage, step);
  again.clear(scope);
  assert.equal(data.size, 0);
});

test("credential-like excerpts and metadata invalidate older persisted choices", () => {
  const { data, store } = setup();
  for (const part of [{ ...step, excerpt: "密码是", end: 13 }, { ...step, thread_title: "Bearer example" }]) {
    store.write(scope, record, "Product", "option");
    store.setPassage(scope, record, part);
    assert.equal(store.read(scope, record).persistence, "memory");
    assert.equal(store.read(scope, record).answer, "Product");
    assert.equal(data.size, 0);
    store.clear(scope);
  }
});

test("legacy JSON answers remain text and expired keys leave quoted drafts unavailable", async () => {
  const { data, store, reload } = await encryptedSetup();
  const text = JSON.stringify({ answer: "", stepReference: step });
  store.write(scope, record, text);
  await settled(store);
  const fresh = reload();
  await settled(fresh);
  assert.equal(fresh.read(scope, record).answer, text);
  assert.equal(fresh.read(scope, record).passage, undefined);
  fresh.setPassage(scope, record, step);
  await settled(fresh);
  const [[key, value]] = data;
  const expired = await encryptedSetup();
  expired.data.set(key, value);
  await settled(expired.store);
  assert.equal(expired.store.read(scope, record).persistence, "unavailable");
  assert.equal(expired.store.read(scope, record).passage, undefined);
  assert.equal(expired.store.setPassage(scope, record, step), false);
});
