import assert from "node:assert/strict";
import test from "node:test";
import { observeRun, type ConnectionPhase } from "./run-connection.ts";
import { boundedRunSnapshot, isCurrentRunScope } from "./run-snapshot-guard.ts";

test("a hung snapshot aborts and rejects without waiting for transport cooperation", async () => {
  let signal: AbortSignal | undefined;
  await assert.rejects(boundedRunSnapshot((value) => {
    signal = value;
    return new Promise<never>(() => {});
  }, 5), { name: "TimeoutError" });
  assert.equal(signal?.aborted, true);
});

test("a delayed snapshot cannot apply after thread navigation", async () => {
  const run = { id: "r1", thread_id: "t1" };
  const scope = { mounted: true, loading: false, threadId: "t1", activeRunId: "r1", latestRunId: "r1" };
  let resolve!: (value: typeof run) => void;
  const pending = boundedRunSnapshot(() => new Promise<typeof run>((done) => { resolve = done; }));
  scope.threadId = "t2";
  scope.activeRunId = "r2";
  scope.latestRunId = "r2";
  resolve(run);
  const snapshot = await pending;
  assert.equal(isCurrentRunScope(scope, snapshot), false);
});

test("scope permits new-thread creation and terminal latest-run refresh without reviving old runs", () => {
  const run = { id: "r1", thread_id: "t1" };
  const scope = { mounted: true, loading: false, threadId: "t1", activeRunId: "r1", latestRunId: "r1" };
  assert.equal(isCurrentRunScope(scope, run), true);
  assert.equal(isCurrentRunScope({ ...scope, activeRunId: null }, run), true);
  assert.equal(isCurrentRunScope({ ...scope, activeRunId: "r2", latestRunId: "r2" }, run), false);
  assert.equal(isCurrentRunScope({ ...scope, mounted: false }, run), false);
  assert.equal(isCurrentRunScope({ ...scope, loading: true }, run), false);
});

test("immediate EOF and successful open without new events exhaust the retry budget", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const phases: (ConnectionPhase | null)[] = [];
  const cursors: number[] = [];
  let online = false;
  let reads = 0;
  const observer = observeRun({
    after: 0, delays: [10, 20],
    listen: async (after, _signal, received, opened) => {
      cursors.push(after);
      opened();
      if (!after) received(2, false);
      if (online) received(7, true);
    },
    reconcile: async () => {
      reads++;
      return { after: 5, live: true };
    },
    changed: phase => phases.push(phase),
  });
  await observer.start();
  assert.equal(phases.at(-1), "reconnecting");
  t.mock.timers.tick(10);
  await new Promise<void>(r => setImmediate(r));
  t.mock.timers.tick(20);
  await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(cursors, [0, 5, 5]);
  assert.equal(phases.at(-1), "disconnected");
  online = true;
  observer.reconnect();
  observer.reconnect();
  await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(cursors, [0, 5, 5, 5]);
  assert.equal(phases.at(-1), null);
  assert.equal(observer.finished, true);
  assert.equal(reads, 7);
});

test("navigation aborts an outstanding snapshot and prevents deferred reconnect", async () => {
  let resolve!: (snapshot: { after: number; live: boolean }) => void;
  let snapshotSignal: AbortSignal | undefined;
  let started = 0;
  const phases: (ConnectionPhase | null)[] = [];
  const observer = observeRun({
    after: 0, delays: [0],
    listen: async () => { started++; throw new Error("offline"); },
    reconcile: signal => {
      snapshotSignal = signal;
      return new Promise(done => { resolve = done; });
    },
    changed: phase => phases.push(phase),
  });
  const pending = observer.start();
  await new Promise<void>(r => setImmediate(r));
  observer.dispose();
  assert.equal(snapshotSignal?.aborted, true);
  resolve({ after: 4, live: true });
  await pending;
  observer.reconnect();
  assert.equal(started, 1);
  assert.deepEqual(phases, []);
});

test("a waiting or terminal durable receipt completes quietly; an online event leaves a healthy stream alone", async () => {
  let close!: () => void;
  let listens = 0;
  const changes: (ConnectionPhase | null)[] = [];
  const observer = observeRun({
    after: 8,
    listen: () => { listens++; return new Promise<void>(done => { close = done; }); },
    reconcile: async () => ({ after: 9, live: false }),
    changed: phase => changes.push(phase),
  });
  const pending = observer.start();
  observer.reconnect();
  assert.equal(listens, 1);
  close();
  await pending;
  observer.reconnect();
  assert.equal(observer.finished, true);
  assert.deepEqual(changes, []);
});
