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
