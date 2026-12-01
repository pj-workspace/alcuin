import assert from "node:assert/strict";
import { isValidPassageRange, markdownParagraphs, rawTextareaRange } from "./rewrite-passage-model.ts";

const content = "😀\r\n\r\n**重复**\r续行\n \t\n**重复**";
const paragraphs = markdownParagraphs(content);
assert.deepEqual(paragraphs.map(({ start, end }) => content.slice(start, end)), ["😀", "**重复**\r续行", "**重复**"]);
assert.equal(paragraphs[2]?.start, content.lastIndexOf("**重复**"));
assert.deepEqual(rawTextareaRange(content, 0, 2), { start: 0, end: 2 });
assert.deepEqual(rawTextareaRange(content, 2, 6), { start: 2, end: 8 });
assert.equal(rawTextareaRange(content, 2, 4), null);
assert.equal(rawTextareaRange(content, 0, 0), null);
assert.equal(rawTextareaRange(content, 0, 100), null);
assert.deepEqual(markdownParagraphs(" \r\n\n"), []);

assert.ok(isValidPassageRange("😀", { start: 0, end: 2 }));
for (const [start, end] of [[0, 1], [1, 2], [0, 0], [-1, 2], [0.5, 2], [0, 3]] as const) {
  assert.equal(isValidPassageRange("😀", { start, end }), false);
}
assert.equal(isValidPassageRange("a".repeat(16_385), { start: 0, end: 16_385 }), false);
assert.equal(isValidPassageRange("   ", { start: 0, end: 3 }), false);

const { verifiedRewriteRange } = await import("./rewrite-landing.ts");
const saved = "😀 repeat\r\n\r\nother\r\n\r\nrepeat";
const exact = { version: 3, start: saved.lastIndexOf("repeat"), end: saved.length, text: "repeat" };
assert.ok(verifiedRewriteRange(saved, 3, exact));
assert.equal(verifiedRewriteRange(saved, 4, exact), false);
assert.equal(verifiedRewriteRange(saved, 3, { ...exact, start: 0 }), false);
assert.equal(verifiedRewriteRange(saved, 3, { ...exact, start: 1.2 }), false);
const { rewriteBlocks } = await import("./rewrite-landing.ts");
const title = "Notes";
const raw = "# Notes\r\n\r\nrepeat\r\n\r\nrepeat";
function sourceBlock(start: number, end: number, text: string, heading = false) {
  return { dataset: { sourceStart: String(start), sourceEnd: String(end) }, textContent: text,
    childNodes: [{ nodeType: 3, data: text }], getAttribute: (name: string) =>
      name === "data-source-start" ? String(start) : name === "data-source-end" ? String(end) : null,
    parentElement: null, hasAttribute: () => heading, getClientRects: () => [{}] };
}
const headingBlock = sourceBlock(0, 11, title, true);
const firstBlock = sourceBlock(0, 6, "repeat");
const secondBlock = sourceBlock(10, 16, "repeat");
const fixture = { querySelectorAll: () => [headingBlock, firstBlock, secondBlock] } as unknown as HTMLElement;
const locate = (start: number, end: number) => rewriteBlocks(fixture, raw, title, { version: 2, start, end, text: raw.slice(start, end) });
assert.deepEqual(locate(2, 7), [headingBlock]);
assert.deepEqual(locate(raw.lastIndexOf("repeat"), raw.length), [secondBlock]);
assert.deepEqual(locate(raw.indexOf("repeat"), raw.length), [firstBlock, secondBlock]);

assert.deepEqual(locate(0, 1), []);
assert.deepEqual(locate(7, 11), []);
