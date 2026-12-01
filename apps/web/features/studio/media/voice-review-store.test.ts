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
  store.select("thread-a", second.id, [1]);
  store.remove("thread-a", first.id);
  assert.deepEqual(store.read("thread-a"), [{ ...second, excludedPositions: [1] }]);
  assert.deepEqual(createVoiceReviewStore().read("thread-a"), []);
});
