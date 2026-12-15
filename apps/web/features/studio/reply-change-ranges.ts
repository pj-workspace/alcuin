import { markdownQuoteRanges } from "@/shared/lib/markdown-dom-range";
import { replyChangeSpans } from "./reply-change-spans";

// A rendered paragraph can contain several literal runs split by formatting or
// citation controls. Only literal runs participate in the text comparison.
function readable(root: Element, content: string) {
  const ranges = markdownQuoteRanges(root, content, 0, content.length);
  ranges.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
  let text = "";
  let previous: Element | null = null;
  const spans = ranges.map(range => {
    const block = range.startContainer.parentElement!.closest("[data-source-start]")!;
    if (previous && previous !== block) text += "\n";
    previous = block;
    const start = text.length;
    text += range.toString();
    return { range, block, start, end: text.length };
  });
  return { text, spans };
}

type Interval = { start: number; end: number };

// Walk both sides in order. An insertion or deletion has a scroll anchor on
// the empty side, but never highlights or quotes the neighbouring text.
function projector({ text, spans }: ReturnType<typeof readable>) {
  let cursor = 0;
  return ({ start, end }: Interval) => {
    while (cursor < spans.length && spans[cursor].end <= start) cursor++;
    const ranges: Range[] = [];
    const blocks = new Set<Element>();
    for (let i = cursor; i < spans.length && spans[i].start < end; i++) {
      const span = spans[i];
      const from = Math.max(start, span.start);
      const raw = text.slice(from, Math.min(end, span.end));
      if (!raw.trim()) continue;
      const part = span.range.cloneRange();
      const offset = part.startOffset + from - span.start;
      part.setStart(span.range.startContainer, offset + raw.length - raw.trimStart().length);
      part.setEnd(span.range.endContainer, offset + raw.trimEnd().length);
      ranges.push(part);
      blocks.add(span.block);
    }
    const nearest = spans[cursor] ?? spans.at(-1);
    const anchor = ranges[0] ?? nearest?.range;
    return { ranges, anchor, text: text.slice(start, end).trim(), block: blocks.size === 1 ? [...blocks][0] : null };
  };
}

export function replyChanges(left: Element, right: Element, original: string, revised: string) {
  const before = readable(left, original);
  const after = readable(right, revised);
  const projectBefore = projector(before);
  const projectAfter = projector(after);
  return replyChangeSpans(before.text, after.text)
    .map(change => ({ before: projectBefore(change.before), after: projectAfter(change.after) }))
    .filter(({ before, after }) => before.ranges.length || after.ranges.length);
}

export type RenderedChange = ReturnType<typeof replyChanges>[number];

// Never infer an offset by searching for the displayed words. A single leaf
// block is the largest unit we can safely take without including siblings.
export function changePassage(side: RenderedChange["before"], content: string, limit: number): Interval | undefined {
  const { block } = side;
  if (!block?.isConnected || block.querySelector("[data-source-start], a, img") ||
      !block.matches("p, li, h1, h2, h3, h4, h5, h6, pre, td, th")) return;
  const start = Number(block.getAttribute("data-source-start"));
  const end = Number(block.getAttribute("data-source-end"));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > content.length) return;
  const raw = content.slice(start, end);
  if (!raw.trim() || /<!--|!\[|[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(raw)) return;
  const length = Array.from(raw).length;
  if (length > limit) return;
  const offset = Array.from(content.slice(0, start)).length;
  return { start: offset, end: offset + length };
}
