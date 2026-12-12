import assert from "node:assert/strict";
import { test } from "node:test";
import { replyChangeSpans } from "./reply-change-spans.ts";

function excerpts(before: string, after: string) {
  return replyChangeSpans(before, after).map(({ before: a, after: b }) =>
    [before.slice(a.start, a.end), after.slice(b.start, b.end)]);
}

test("separate replacements stay paired across punctuation and different word lengths", () => {
  assert.deepEqual(excerpts("本轮计划包括研发/上线。", "本轮计划包括设计/交付。"), [["研发", "设计"], ["上线", "交付"]]);
  assert.deepEqual(excerpts("  Open Friday at ten.\r\n", "  Open Saturday at noon.\r\n"),
    [["Friday", "Saturday"], ["ten", "noon"]]);
});

test("inserted and deleted blocks get a caret on the opposite side, excluding separator whitespace", () => {
  const short = "首段\n末段", long = "首段\n新增\n末段";
  const caret = { start: 3, end: 3 }, added = { start: 3, end: 5 };
  assert.deepEqual(replyChangeSpans(short, long), [{ before: caret, after: added }]);
  assert.deepEqual(replyChangeSpans(long, short), [{ before: added, after: caret }]);
  assert.deepEqual(excerpts("服务时间周五上午九点，周一恢复。", "服务时间周五九点，周一恢复办公。"),
    [["上午", ""], ["", "办公"]]);
});

test("UTF-16 ranges keep emoji sequences and combining marks intact", () => {
  assert.deepEqual(replyChangeSpans("带上证件 👩🏽‍💻，Café opens here.", "带上证件 👩🏻‍💻，Café opens here."), [
    { before: { start: 5, end: 12 }, after: { start: 5, end: 12 } },
    { before: { start: 13, end: 18 }, after: { start: 13, end: 17 } },
  ]);
});

test("spacing and block boundaries do not create stops or shift source offsets", () => {
  assert.deepEqual(replyChangeSpans("第一段\r\n\n旧内容\n结束", "第一段\n新内容\n结束"),
    [{ before: { start: 6, end: 7 }, after: { start: 4, end: 5 } }]);
  assert.deepEqual(replyChangeSpans("  首段\n\n末段 ", "首段末段"), []);
  assert.deepEqual(replyChangeSpans("a b c", "abc"), []);
  assert.deepEqual(excerpts("check list approved on Friday.", "checklist approved on Sunday."), [["Friday", "Sunday"]]);
});

test("distant changes never swallow matching paragraphs, even in a single line or repeated blocks", () => {
  for (const middle of ["相同内容".repeat(3000), "重复段落\n".repeat(2500)]) {
    const before = "计划：研发\n" + middle + "上线。";
    const after = "计划：设计\n" + middle + "交付。";
    assert.deepEqual(excerpts(before, after), [["研发", "设计"], ["上线", "交付"]]);
  }
});

test("unrelated, identical, empty, over-budget or oversized replies have no navigable changes", () => {
  assert.deepEqual(replyChangeSpans("阅览室关闭。", "请提前预约。"), []);
  assert.deepEqual(replyChangeSpans("相同", "相同"), []);
  assert.deepEqual(replyChangeSpans("", "全新内容"), []);
  const middle = "正文".repeat(500);
  assert.deepEqual(replyChangeSpans("甲".repeat(300) + middle + "旧", "乙".repeat(300) + middle + "新"), []);
  const limit = "文".repeat(16_383);
  assert.deepEqual(excerpts(limit + "旧", limit + "新"), [["旧", "新"]]);
  assert.deepEqual(replyChangeSpans(limit + "旧", limit + "新增"), []);
});
