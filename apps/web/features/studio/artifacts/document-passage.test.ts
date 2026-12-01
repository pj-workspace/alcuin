import assert from "node:assert/strict";
import { createDocumentPassageFinder, passageContainsQuote } from "./document-passage.ts";

function finds(before: string, passage: string, after: string, quote: string) {
  assert.deepEqual(createDocumentPassageFinder(before + passage + after)(quote), {
    start: before.length, end: before.length + passage.length,
  });
}
finds("📜前言\n", "**文档段落**\r\n\n\t看这里😀", "。", " **文档段落** 看这里😀 ");
finds("", "six\t words", "", "six \n words");
finds("a📜", "😀😀😀😀😀😀", "", "😀😀😀😀😀😀");
for (const [content, quote] of [
  ["aaaaaaa", "aaaaaa"],
  ["alpha beta | alpha\n\tbeta", "alpha beta"],
  ["文档这句话和另外一段", "文档这句话和结尾"],
  ["Alpha, beta", "alpha, beta"],
  ["Alpha, beta", "Alpha. beta"],
  ["alpha beta", "alphabeta"],
  ["alphabeta", "alpha beta"],
  ["😀😀😀😀😀", "😀😀😀😀😀"],
  ["中".repeat(33_332) + "needle", "needle"],
  ["a".repeat(16_385), "a".repeat(16_385)],
]) assert.equal(createDocumentPassageFinder(content!)(quote!), null);

const withinLimit = createDocumentPassageFinder("中".repeat(33_330) + "0123456789");
assert.deepEqual(withinLimit("012345"), { start: 33_330, end: 33_336 });
assert.deepEqual(withinLimit("456789"), { start: 33_334, end: 33_340 });

assert.ok(passageContainsQuote("材料将在\r\n　周五开放。", "材料将在周五开放。", true));
assert.ok(passageContainsQuote("Archive opens\nFriday.", "opens Friday.", false));
assert.ok(!passageContainsQuote("材料将在\n周五开放。", "材料将在周五开放。", false));
assert.ok(!passageContainsQuote("材料将在\n\n周五开放。", "材料将在周五开放。", true));
assert.ok(!passageContainsQuote("材料将在周五开放。", "材料将在周五开放！", true));
