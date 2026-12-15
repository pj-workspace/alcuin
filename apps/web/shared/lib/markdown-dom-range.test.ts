import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown, { type ExtraProps } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkCitationMarkers } from "../../features/studio/citations/citation-model.ts";
import { prepareArtifactMarkdown } from "./markdown.ts";
import { artifactSourceBlocks } from "./markdown-source-blocks.ts";
import { markdownDomRange, markdownQuoteRanges, markdownSourceRange, markdownVisibleOverlap } from "./markdown-dom-range.ts";

function render(content: string) {
  const { markdown, sourceOffset } = prepareArtifactMarkdown(content);
  const blocks: Element[] = [];
  const endpoints: unknown[] = [];
  const range = { setStart: (node: Text, offset: number) => endpoints.push([node.data, offset]),
    setEnd: (node: Text, offset: number) => endpoints.push([node.data, offset]) };
  type ElementNode = NonNullable<ExtraProps["node"]>;
  function dom(node: ElementNode) {
    const childNodes: unknown[] = node.children.map(child => child.type === "element" ? dom(child) :
      { nodeType: 3, data: child.type === "text" ? child.value : "" });
    const block = { nodeType: 1, localName: node.tagName, childNodes,
      getAttribute: (name: string) => node.properties[name] === undefined ? null : String(node.properties[name]),
      ownerDocument: { createRange: () => range } } as unknown as Element;
    if ("data-source-start" in node.properties) blocks.push(block);
    return block;
  }
  const inspect = () => (root: Pick<ElementNode, "children">) => {
    for (const child of root.children) if (child.type === "element") dom(child);
  };
  renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm, remarkCitationMarkers],
    rehypePlugins: [artifactSourceBlocks(sourceOffset, content), inspect] }, markdown));
  return { blocks, endpoints, range };
}

test("repeated text and punctuation use the requested UTF-16 occurrence", () => {
  const content = "head\r\n\r\n😀重复 重复。";
  const { blocks, endpoints, range } = render(content);
  const block = blocks[1]!;
  assert.equal(block.getAttribute("data-source-runs"), null);
  const at = content.lastIndexOf("重复");
  assert.equal(markdownDomRange(block, content, at, content.length), range);
  assert.deepEqual(endpoints, [["😀重复 重复。", 5], ["😀重复 重复。", 8]]);
  assert.ok(markdownVisibleOverlap(block, content.length - 1, content.length));
});

test("strikethrough and link labels retain identity, destinations and citation controls stay hidden", () => {
  const content = "again ~~again~~ [again](https://a.co/again) [[cite:again]] again";
  const { blocks: [block], endpoints, range } = render(content);
  const strike = content.indexOf("~~") + 2;
  const label = content.indexOf("[") + 1;
  assert.equal(markdownDomRange(block!, content, strike, label + 5), range);
  assert.deepEqual(endpoints, [["again", 0], ["again", 5]]);
  const target = content.indexOf("https:");
  const marker = content.indexOf("[[");
  assert.equal(markdownVisibleOverlap(block!, target, target + 5), false);
  assert.equal(markdownVisibleOverlap(block!, marker, marker + 14), false);
  assert.ok(markdownDomRange(block!, content, content.lastIndexOf("again"), content.length));
});

test("fenced and inline code keep literal link syntax visible", () => {
  const content = "```md\r\n](url)\r\n```\r\n\r\n`](url)`";
  const { blocks } = render(content);
  for (const [i, offset] of [content.indexOf("url"), content.lastIndexOf("url")].entries()) {
    assert.ok(markdownVisibleOverlap(blocks[i]!, offset, offset + 3));
    assert.ok(markdownDomRange(blocks[i]!, content, offset, offset + 3));
  }
});

test("decoded entity has visible block overlap, without an invented character offset", () => {
  const content = "before &amp; after";
  const { blocks: [block] } = render(content);
  assert.ok(markdownVisibleOverlap(block!, 7, 12));
  assert.equal(markdownDomRange(block!, content, 7, 12), null);
});

test("conversation excerpts highlight selected visible words across formatted paragraphs", () => {
  const content = "🌙 again **again**\n\nNext [[cite:s1]] until noon";
  const { blocks, endpoints, range } = render(content);
  const root = { querySelectorAll: () => blocks, ownerDocument: { createRange: () => range } } as unknown as Element;
  const ranges = markdownQuoteRanges(root, content, content.indexOf("**"), content.indexOf("noon"));
  assert.equal(ranges.length, 3);
  assert.deepEqual(endpoints, [
    ["again", 0], ["again", 5],
    ["Next ", 0], ["Next ", 5],
    [" until noon", 0], [" until noon", 7],
  ]);
});

test("DOM selection resolves repeated occurrences and spans original Markdown formatting", () => {
  const content = "😀same same **bold** end";
  const { blocks: [block] } = render(content);
  const [plain, bold, tail] = Array.from(block!.childNodes);
  const chosen = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number, nodes: Node[]) =>
    ({ startContainer, startOffset, endContainer, endOffset, intersectsNode: (node: Node) => nodes.includes(node) }) as Range;
  const repeat = markdownSourceRange(block!, content, chosen(plain!, 7, plain!, 11, [plain!]));
  assert.deepEqual(repeat, { start: 7, end: 11 });
  const across = markdownSourceRange(block!, content, chosen(plain!, 7, tail!, 4, [plain!, bold!, bold!.childNodes[0]!, tail!]));
  assert.equal(content.slice(across!.start, across!.end), "same **bold** end");

  const button = { nodeType: 1, localName: "button" } as unknown as Node;
  const generated = { ...block, childNodes: [plain, button, tail] } as unknown as Element;
  assert.equal(markdownSourceRange(generated, content, chosen(plain!, 7, tail!, 4, [plain!, button, tail!])), null);
});

test("quoting visible prose cannot silently include a Markdown link destination", () => {
  const content = "read [the guide](https://example.org/internal) today";
  const { blocks: [block] } = render(content);
  const [plain, link, tail] = Array.from(block!.childNodes);
  const label = link!.childNodes[0]!;
  const range = (start: Node, finish: Node, endOffset: number, nodes: Node[]) =>
    ({ startContainer: start, startOffset: 0, endContainer: finish, endOffset,
      intersectsNode: (node: Node) => nodes.includes(node) }) as Range;
  const inside = markdownSourceRange(block!, content, range(label, label, 9, [link!, label]));
  assert.equal(content.slice(inside!.start, inside!.end), "the guide");
  assert.equal(markdownSourceRange(block!, content, range(plain!, tail!, 6, [plain!, link!, label, tail!])), null);
});

test("citation punctuation round-trips without exposing the preceding marker", () => {
  const content = "先说。再说[[cite:s1]][[cite:s6]]。然后继续";
  const { blocks: [block], range, endpoints } = render(content);
  const [lead, firstLink, suffix, tail] = Array.from(block!.childNodes);
  assert.equal((suffix as Element).localName, "span");
  const [lastLink, punctuation] = Array.from(suffix!.childNodes);
  const offset = content.lastIndexOf("。");
  assert.equal(markdownDomRange(block!, content, offset, offset + 1), range);
  assert.deepEqual(endpoints, [["。", 0], ["。", 1]]);
  const selected = (start: Node, end: Node, endOffset: number, nodes: Node[]) => ({
    startContainer: start, startOffset: 0, endContainer: end, endOffset,
    intersectsNode: (node: Node) => nodes.includes(node),
  }) as Range;
  assert.deepEqual(markdownSourceRange(block!, content,
    selected(punctuation!, tail!, 2, [suffix!, punctuation!, tail!])), { start: offset, end: offset + 3 });
  assert.equal(markdownSourceRange(block!, content,
    selected(lead!, punctuation!, 1, [lead!, firstLink!, firstLink!.childNodes[0]!, suffix!, lastLink!, punctuation!])), null);
});

test("whole-paragraph selections bridge only the exact resolved citation at the current source offset", () => {
  const content = "阅览室上午十点开放。 [[cite:s1]] 请提前登记。";
  const { blocks: [block] } = render(content);
  const [first, , last] = Array.from(block.childNodes);
  const attributes: Record<string, string> = {
    "data-citation-id": "s1", "data-citation-href": "#alcuin-citation-s1", "data-citation-event": "evt_1",
  };
  const marker = { nodeType: 1, localName: "button", getAttribute: (key: string) => attributes[key] };
  const paragraph = { ...block, childNodes: [first, marker, last] } as unknown as Element;
  const all = { startContainer: paragraph, startOffset: 0, endContainer: paragraph, endOffset: 3,
    intersectsNode: () => true } as unknown as Range;
  assert.deepEqual(markdownSourceRange(paragraph, content, all), { start: 0, end: content.length });
  const inner = { ...all, startContainer: first, startOffset: 3, endContainer: last, endOffset: 3 } as Range;
  assert.deepEqual(markdownSourceRange(paragraph, content, inner), { start: 3, end: content.indexOf(" 请") + 3 });
  const throughMarker = { ...all, endOffset: 2, intersectsNode: (node: Node) => node !== last } as Range;
  assert.deepEqual(markdownSourceRange(paragraph, content, throughMarker), { start: 0, end: content.indexOf(" 请") });
  assert.equal(markdownSourceRange(paragraph, content.replace("s1", "s2"), all), null);
  attributes["data-citation-event"] = "";
  assert.equal(markdownSourceRange(paragraph, content, all), null);
});
