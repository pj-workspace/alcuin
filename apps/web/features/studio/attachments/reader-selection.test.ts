import assert from "node:assert/strict";
import test from "node:test";
import { passageSelection } from "./reader-selection.ts";

// DOM fixture models the Text/Element properties consumed by passageSelection.
// Boundary offsets are native Range offsets (UTF-16 within Text, child indices within Element).
class FixtureNode {
  nodeType: number;
  data: string;
  childNodes: FixtureNode[];
  attrs: Record<string, string>;
  constructor(nodeType: number, data: string, childNodes: FixtureNode[] = [], attrs: Record<string, string> = {}) {
    this.nodeType = nodeType; this.data = data; this.childNodes = childNodes; this.attrs = attrs;
  }
  contains(node: FixtureNode): boolean { return node === this || this.childNodes.some(child => child.contains(node)); }
  querySelector(selector: string): FixtureNode | null {
    const attribute = selector.slice(1, -1);
    for (const child of this.childNodes) {
      if (child.hasAttribute(attribute)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  hasAttribute(key: string) { return Object.hasOwn(this.attrs, key); }
  getAttribute(key: string) { return this.attrs[key] ?? null; }
}
const text = (data: string) => new FixtureNode(3, data);
const el = (...children: FixtureNode[]) => new FixtureNode(1, "", children);
const span = (start: number, ...children: FixtureNode[]) =>
  new FixtureNode(1, "", children, { "data-source-text": "", "data-source-start": String(start) });
function read(root: FixtureNode, first: FixtureNode, from: number, last: FixtureNode, to: number) {
  return passageSelection({ startContainer: first, startOffset: from, endContainer: last, endOffset: to,
    collapsed: first === last && from === to } as unknown as Range, root as unknown as HTMLElement);
}

test("anchors repeated text to the selected node and converts UTF-16 into source code points", () => {
  const second = text("😀重复正文");
  const root = el(span(5, text(second.data)), span(35, second));
  assert.deepEqual(read(root, second, 2, second, 4), { start: 36, end: 38 });
  assert.deepEqual(read(root, second, 0, second, 2), { start: 35, end: 36 });
  assert.equal(read(root, second, 1, second, 3), null);
});

test("preserves original gaps for text or element boundaries and highlighted nested text", () => {
  const head = text("😀甲");
  const tail = text("乙乙");
  const first = span(20, head, el(tail));
  const other = span(40, text("结束"));
  const root = el(el(el(), first, el()), el(other));
  assert.deepEqual(read(root, head, 2, other, 1), { start: 21, end: 42 });
  assert.deepEqual(read(root, first, 1, other, 0), { start: 22, end: 24 });
  assert.deepEqual(read(root, root, 0, root, 2), { start: 20, end: 42 });
  assert.deepEqual(read(root, first, 0, first, 1), { start: 20, end: 22 });
});

test("rejects synthetic or external text, collapsed or blank selections and overlapping source annotations", () => {
  const first = text("one");
  const last = text("two");
  const synthetic = text("toolbar");
  const spaces = text("  ");
  const root = el(span(2, first), el(synthetic), span(20, last), span(30, spaces));
  assert.equal(read(root, first, 1, last, 2), null);
  assert.equal(read(root, synthetic, 0, synthetic, 2), null);
  assert.equal(read(root, synthetic, synthetic.data.length, last, 2), null);
  assert.equal(read(root, root.childNodes[1]!, 1, last, 2), null);
  assert.equal(read(root, text("one"), 0, last, 1), null);
  assert.equal(read(root, last, 2, last, 2), null);
  assert.equal(read(root, spaces, 0, spaces, 2), null);
  const overlap = el(span(10, first), span(8, last));
  assert.equal(read(overlap, first, 0, last, 1), null);
});
