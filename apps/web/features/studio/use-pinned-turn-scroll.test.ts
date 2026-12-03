import assert from "node:assert/strict";
import test from "node:test";

import { followAfterScroll, pinnedTurnSpacerPx, latestContentDistance } from "./use-pinned-turn-scroll.ts";
import { createScrollMeasureScheduler, type ScrollMeasureMode } from "./scroll-measure-scheduler.ts";

test("short active turns receive only viewport clearance", () => {
  assert.equal(pinnedTurnSpacerPx(760, 260), 476);
});

test("pinning clearance is not mistaken for unseen content", () => {
  assert.equal(latestContentDistance(1100, 500, 0, 600), 0);
  assert.equal(latestContentDistance(1800, 0, 400, 600), 800);
  assert.equal(latestContentDistance(1800, 0, 1200, 600), 0);
  assert.equal(latestContentDistance(1800, 0, 1300, 600), 0);
});

test("scroll events from a citation dialog or selection cannot release a reading hold at the tail", () => {
  assert.equal(followAfterScroll(false, true, 20, 12), false);
  assert.equal(followAfterScroll(false, true, 0, 0), false);
});

test("downward movement resumes following only after reaching the content tail", () => {
  assert.equal(followAfterScroll(false, false, 60, 150), false);
  assert.equal(followAfterScroll(false, false, 60, 50), true);
  assert.equal(followAfterScroll(false, false, -5, 50), false);
  assert.equal(followAfterScroll(true, false, -30, 120), false);
});

test("long active turns do not create trailing blank space", () => {
  assert.equal(pinnedTurnSpacerPx(760, 900), 0);
});

test("conversation history position never inflates the spacer", () => {
  const spacer = pinnedTurnSpacerPx(760, 260);
  assert.ok(spacer < 760);
});

test("token, resize and spacer changes share one measurement per frame", () => {
  const frames = new Map<number, () => void>();
  const measured: ScrollMeasureMode[] = [];
  let nextId = 0;
  const scheduler = createScrollMeasureScheduler(
    (mode) => measured.push(mode),
    (callback) => { frames.set(++nextId, callback); return nextId; },
    (id) => { frames.delete(id); },
  );
  scheduler.schedule("follow");
  scheduler.schedule("pin");
  scheduler.schedule("follow");
  assert.equal(frames.size, 1);
  const callback = frames.get(1)!;
  frames.delete(1);
  callback();
  assert.deepEqual(measured, ["pin"]);
  scheduler.schedule("follow");
  assert.equal(frames.size, 1);
  frames.get(2)!();
  assert.deepEqual(measured, ["pin", "follow"]);
});

test("navigation and unmount cancel queued measurements without poisoning later turns", () => {
  const callbacks: Array<() => void> = [];
  const cancelled: number[] = [];
  const measured: ScrollMeasureMode[] = [];
  const scheduler = createScrollMeasureScheduler(
    (mode) => measured.push(mode),
    (callback) => { callbacks.push(callback); return callbacks.length; },
    (id) => cancelled.push(id),
  );
  scheduler.schedule("pin");
  scheduler.cancel();
  assert.deepEqual(cancelled, [1]);
  callbacks[0](); // A late, already-cancelled callback has no pending work.
  assert.deepEqual(measured, []);
  scheduler.schedule("follow");
  callbacks[0](); // A stale callback must not consume the next turn's work.
  assert.deepEqual(measured, []);
  callbacks[1]();
  assert.deepEqual(measured, ["follow"]);
});
