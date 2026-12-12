import assert from "node:assert/strict";
import test from "node:test";

import { planChanges } from "./plan-changes.ts";

const steps = (...titles: string[]) => titles.map(title => ({ title }));

test("insertion and deletion preserve original indices without implying moves", () => {
  assert.deepEqual(planChanges(steps("A", "B", "C"), steps("X", "A", "B")), [
    { kind: "added", beforeIndex: null, afterIndex: 0 },
    { kind: "unchanged", beforeIndex: 0, afterIndex: 1 },
    { kind: "unchanged", beforeIndex: 1, afterIndex: 2 },
    { kind: "removed", beforeIndex: 2, afterIndex: null },
  ]);
});

test("one move across several steps has a single marker", () => {
  assert.deepEqual(planChanges(steps("A", "B", "C"), steps("C", "A", "B")), [
    { kind: "moved", beforeIndex: 2, afterIndex: 0 },
    { kind: "unchanged", beforeIndex: 0, afterIndex: 1 },
    { kind: "unchanged", beforeIndex: 1, afterIndex: 2 },
  ]);
});

test("duplicate titles reserve unchanged descriptions before matching edits", () => {
  const a = { title: "Check", description: "First" };
  const b = { title: "Check", description: "Second" };
  assert.deepEqual(planChanges([a, b], [{ ...b, description: "Revised" }, a]), [
    { kind: "edited", beforeIndex: 1, afterIndex: 0 },
    { kind: "unchanged", beforeIndex: 0, afterIndex: 1 },
  ]);
});

test("identical duplicates retain the occurrence in sequence", () => {
  assert.deepEqual(planChanges(steps("A", "B", "A"), steps("B", "A")), [
    { kind: "unchanged", beforeIndex: 1, afterIndex: 0 },
    { kind: "unchanged", beforeIndex: 2, afterIndex: 1 },
    { kind: "removed", beforeIndex: 0, afterIndex: null },
  ]);
});

test("rename evidence includes an unchanged description or an expanded title", () => {
  const description = "Review available sources";
  const before = [{ title: "Read", description }, { title: "汇总结果" }];
  const after = [{ title: "Investigate", description }, { title: "汇总核查结果" }];
  assert.deepEqual(planChanges(before, after).map(change => change.kind), ["edited", "edited"]);
});

test("unrelated replacements and ambiguous renames stay separate", () => {
  assert.deepEqual(planChanges(steps("整理资料"), steps("发送邮件")).map(c => c.kind), ["added", "removed"]);
  assert.deepEqual(planChanges(steps("Draft"), steps("Draft A", "Draft B")).map(c => c.kind), ["added", "added", "removed"]);
});

test("empty plans and optional descriptions", () => {
  assert.deepEqual(planChanges([], []), []);
  assert.deepEqual(planChanges(steps("A"), [{ title: " A ", description: " " }]), [
    { kind: "unchanged", beforeIndex: 0, afterIndex: 0 },
  ]);
});

test("reversal keeps the middle step in place and marks both ends", () => {
  assert.deepEqual(planChanges(steps("A", "B", "C"), steps("C", "B", "A")).map(c => c.kind),
    ["moved", "unchanged", "moved"]);
});
