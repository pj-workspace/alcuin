import assert from "node:assert/strict";
import { test } from "node:test";
import type { SavedPassage } from "@alcuin/contracts";
import { matchesSavedPassage } from "./save-passage.ts";

const pointer = { thread_id: "chat", run_id: "run", role: "assistant", start: 2, end: 4 } as const;
const excerpt = "🍵茶";
const saved: SavedPassage = {
  ...pointer, excerpt, thread_title: "Tea", created_at: "2026-12-12T12:00:00Z",
  id: "svp_example", saved_at: "2026-12-12T12:01:00Z",
};

test("a saved passage must match the exact source, not just the selected words", () => {
  assert.ok(matchesSavedPassage(pointer, excerpt, saved));
  assert.equal(matchesSavedPassage({ ...pointer, role: "user" }, excerpt, saved), false);
  for (const mismatch of [{ thread_id: "other" }, { run_id: "other" }, { id: "" }, { saved_at: "invalid" },
    { start: 1 }, { end: 5 }, { excerpt: "🍵水" }]) {
    assert.equal(matchesSavedPassage(pointer, excerpt, { ...saved, ...mismatch }), false);
  }
});

test("saved ranges count Unicode code points and exclude empty and oversized selections", () => {
  for (const [text, end, accepted] of [["  ", 4, false], [excerpt, 5, false],
    ["🍵".repeat(1200), 1202, true], ["🍵".repeat(1201), 1203, false]] as const) {
    assert.equal(matchesSavedPassage({ ...pointer, end }, text, { ...saved, excerpt: text, end }), accepted);
  }
});
