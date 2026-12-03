import assert from "node:assert/strict";
import test from "node:test";
import { excerptAt } from "./citation-marker-excerpt.ts";

test("numbered citations immediately before or after punctuation select the same claim", () => {
  for (const [first, claim, last] of [
    ["Earlier. ", "Use v2.1 today.", " Next."],
    ["第一句。", "请使用 v2.1。", "下一句。"],
  ]) {
    const prose = first + claim + " " + last;
    const end = first.length + claim.length;
    for (const at of [end - 1, end, end + 1]) assert.equal(excerptAt(prose, at, at), claim);
  }
});

test("linked noun retains its sentence, including words following the link", () => {
  const text = "先登记。The 借阅期限 is seven days. 归还书籍。";
  const at = text.indexOf("借阅期限");
  assert.equal(excerptAt(text, at, at + 4), "The 借阅期限 is seven days.");
});

test("long linked text is bounded and truncation preserves whole Unicode code points", () => {
  // Position a surrogate pair across each raw clipping boundary.
  const before = "x".repeat(150) + "😀" + "x".repeat(31);
  const label = "y".repeat(205) + "📖" + "y".repeat(1000);
  const prose = before + label;
  assert.equal(excerptAt(prose, before.length, prose.length),
    "…" + "x".repeat(31) + "y".repeat(205) + "…");
});
