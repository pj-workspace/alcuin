import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRewrite } from "./rewrite-diff.ts";

function diff(original: string, suggested: string) {
  const result = compareRewrite(original, suggested);
  assert.ok(result);
  assert.equal(result.original.map(run => run.text).join(""), original);
  assert.equal(result.suggested.map(run => run.text).join(""), suggested);
  return [result.original, result.suggested].map(side => side.filter(run => run.changed).map(run => run.text));
}

test("readers can spot a weekday and time separately in Chinese", () => {
  assert.deepEqual(diff("档案馆将于周五上午九点开放。", "档案馆将于周六上午十点开放。"), [["五", "九"], ["六", "十"]]);
});
test("English changes preserve whole words, punctuation and source whitespace", () => {
  assert.deepEqual(diff("  Open Friday at ten.\r\n", "  Open Saturday at noon.\r\n"), [["Friday", "ten"], ["Saturday", "noon"]]);
});
test("emoji, combining marks, pure insertions and deletions keep their boundaries", () => {
  assert.deepEqual(diff("带上证件 👩🏽‍💻，欢迎来访", "带上证件 👩🏻‍💻，欢迎来访"), [["👩🏽‍💻"], ["👩🏻‍💻"]]);
  assert.deepEqual(diff("Café opens here.", "Café opens here."), [["Café"], ["Café"]]);
  assert.deepEqual(diff("开馆时间周五。", "开馆时间周五上午。"), [[], ["上午"]]);
  assert.deepEqual(diff("开馆时间周五上午。", "开馆时间周五。"), [["上午"], []]);
});
test("entirely new passages, identical text and very large rewrites use complete plain comparisons", () => {
  assert.equal(compareRewrite("阅览室关闭。", "请提前预约。"), null);
  assert.equal(compareRewrite("Same", "Same"), null);
  assert.equal(compareRewrite("A", "B".repeat(80_000)), null);
});
