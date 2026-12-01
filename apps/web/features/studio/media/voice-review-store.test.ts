import assert from "node:assert/strict";
import test from "node:test";
import { createVoiceReviewStore } from "./voice-review-store.ts";
import type { VoiceCallReview } from "./voice-excerpt.ts";

test("parked reviews retain their own selection and never appear in another conversation", () => {
  const store = createVoiceReviewStore();
  const excerpt: VoiceCallReview = {
    startedAt: "2026-12-02T09:10:00Z", model: "fixture",
    turns: [{ position: 1, role: "assistant", text: "Agreed." }],
  };
  store.park("thread-a", excerpt, [1]);
  store.park("thread-a", excerpt, []);
  const [first, second] = store.read("thread-a");
  assert.deepEqual(store.read("thread-b"), []);
  assert.notEqual(first.id, second.id);
  store.correct("thread-b", first.id, 1, "wrong thread");
  store.correct("thread-a", first.id, 1, "Confirmed.");
  assert.equal(store.read("thread-a")[0].turns[0].correction, "Confirmed.");
  assert.deepEqual(store.read("thread-a")[0].excludedPositions, [1]);
  assert.equal(store.read("thread-a")[0].turns[0].text, "Agreed.");
  assert.equal(store.read("thread-a")[1].turns[0].correction, undefined);
  store.correct("thread-a", first.id, 1, undefined);
  assert.equal(store.read("thread-a")[0].turns[0].correction, undefined);
  assert.deepEqual(store.read("thread-b"), []);
  store.select("thread-a", second.id, [1]);
  store.remove("thread-a", first.id);
  assert.deepEqual(store.read("thread-a"), [{ ...second, excludedPositions: [1] }]);
  assert.deepEqual(createVoiceReviewStore().read("thread-a"), []);
});

test("editing highlights stays local to the call and preserves manual selections", () => {
  const store = createVoiceReviewStore();
  const call: VoiceCallReview = {
    startedAt: "2026-12-01T10:00:00Z", model: "voice",
    turns: [
      { position: 1, role: "user", text: "Send the revised brief." },
      { position: 2, role: "assistant", text: "Include the revised deadline." },
    ],
    highlightedPositions: [2],
  };
  store.park("handover", call, [1]);
  store.park("handover", call, []);
  const [first, second] = store.read("handover");
  store.toggleHighlight("another-thread", first.id, 2);
  store.toggleHighlight("handover", first.id, 9);
  assert.equal(store.read("handover")[0], first);
  store.toggleHighlight("handover", first.id, 1);
  assert.deepEqual(store.read("handover")[0].highlightedPositions, [1, 2]);
  assert.deepEqual(store.read("handover")[0].excludedPositions, [1]);
  store.toggleHighlight("handover", first.id, 2);
  assert.deepEqual(store.read("handover")[0].highlightedPositions, [1]);
  assert.equal(store.read("handover")[1], second);
  assert.deepEqual(second.highlightedPositions, [2]);
  assert.deepEqual(store.read("another-thread"), []);
  assert.deepEqual(createVoiceReviewStore().read("handover"), []);
});
