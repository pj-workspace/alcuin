import assert from "node:assert/strict";
import test from "node:test";
import type { SavedPassage } from "@alcuin/contracts";
import { passagePreview } from "./saved-passage-preview.ts";

const saved: SavedPassage = {
  id: "saved", thread_id: "source", thread_title: "Notes", run_id: "reply", role: "assistant",
  created_at: "2026-12-01T01:00:00Z", saved_at: "2026-12-01T01:03:00Z",
  excerpt: "🌿 [[cite:s1]] `[[cite:s2]]`", start: 80, end: 106,
  citation_markers: [{ start: 2, end: 13, citation_id: "s1" }],
};

test("the list counts only marked prose citations and keeps code examples literal", () => {
  assert.deepEqual(passagePreview(saved, "", true), { text: "🌿  `[[cite:s2]]`", citations: 1 });
  const invalid = { ...saved, citation_markers: [{ start: 3, end: 14, citation_id: "s1" }] };
  assert.deepEqual(passagePreview(invalid, "", false), { text: saved.excerpt, citations: 0 });
});

test("a deep literal match is visible without shortening the saved quote or splitting a Unicode character", () => {
  const excerpt = "📖".repeat(65) + "A+B (1)";
  const item = { ...saved, excerpt, end: 80 + [...excerpt].length, citation_markers: null };
  assert.equal(passagePreview(item, "a+b (1)", true).text, "…" + "📖".repeat(22) + "A+B (1)");
  assert.equal(passagePreview(item, "", true).text, excerpt);
});
