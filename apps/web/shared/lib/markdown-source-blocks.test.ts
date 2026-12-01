import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { prepareArtifactMarkdown } from "./markdown.ts";
import { artifactSourceBlocks } from "./markdown-source-blocks.ts";

test("rendered blocks point into the original UTF-16 source across normalization", () => {
  const input = ["# 😀", "", "same **text**", "", "same **text**", "",
    "1．", "  first", "2.", "  next", "", "> block", "", "```js", "x", "```", "",
    "｜ h ｜", "｜---｜", "｜ v ｜"].join("\r\n");
  const { markdown, sourceOffset } = prepareArtifactMarkdown(input);
  const html = renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm], rehypePlugins: [artifactSourceBlocks(sourceOffset, input)],
  }, markdown));
  const spans = [...html.matchAll(/<(\w+)[^>]*? data-source-start="(\d+)" data-source-end="(\d+)"/g)]
    .map(([, tag, begin, end]) => ({ tag, start: Number(begin), text: input.slice(Number(begin), Number(end)) }));
  const texts = (tag: string) => spans.filter(span => span.tag === tag).map(span => span.text);
  assert.deepEqual(texts("h1"), ["# 😀"]);
  const paragraphs = spans.filter(span => span.tag === "p");
  assert.deepEqual(paragraphs.slice(0, 2).map(span => span.start), [input.indexOf("same"), input.lastIndexOf("same")]);
  assert.deepEqual(texts("p"), ["same **text**", "same **text**", "block"]);
  assert.deepEqual(texts("li"), ["1．\r\n  first", "2.\r\n  next"]);
  assert.deepEqual(texts("blockquote"), ["> block"]);
  assert.deepEqual(texts("pre"), ["```js\r\nx\r\n```"]);
  assert.deepEqual(texts("table"), ["｜ h ｜\r\n｜---｜\r\n｜ v ｜"]);
  assert.deepEqual(texts("tr"), ["｜ h ｜", "｜ v ｜"]);
  assert.equal(texts("td").length, 1);
  assert.doesNotMatch(html, /<(?:strong|code) [^>]*data-source-/);
});
