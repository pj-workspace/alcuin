"use client";

import { useEffect, useState, type RefObject } from "react";
import { preinit } from "react-dom";
import { markdownQuoteRanges } from "@/shared/lib/markdown-dom-range";
import { compareRewrite } from "./artifacts/rewrite-diff";

// Use only literal Markdown runs, including those in the inactive mobile pane.
// Generated controls and citation numbers have no verified source range.
function readable(root: Element, content: string) {
  const ranges = markdownQuoteRanges(root, content, 0, content.length);
  let text = "";
  let previous: Element | null = null;
  const spans = ranges.map(range => {
    const block = range.startContainer.parentElement!.closest("[data-source-start]");
    if (previous && previous !== block) text += "\n";
    previous = block;
    const start = text.length;
    text += range.toString();
    return { range, start, end: text.length };
  });
  return { text, spans };
}

function changedRanges({ spans }: ReturnType<typeof readable>, runs: { text: string; changed: boolean }[]) {
  const result: Range[] = [];
  let offset = 0, index = 0;
  for (const run of runs) {
    const from = offset;
    offset += run.text.length;
    if (!run.changed || !run.text.trim()) continue;
    while (index < spans.length && spans[index].end <= from) index++;
    for (let i = index; i < spans.length && spans[i].start < offset; i++) {
      const { range, start, end } = spans[i];
      const begin = Math.max(from, start);
      const slice = run.text.slice(begin - from, Math.min(offset, end) - from);
      if (!slice.trim()) continue;
      const part = range.cloneRange();
      part.setStart(range.startContainer, begin - start + slice.length - slice.trimStart().length);
      part.setEnd(range.endContainer, begin - start + slice.trimEnd().length);
      result.push(part);
    }
  }
  return result;
}

const names = ["alcuin-reply-before", "alcuin-reply-after"];

export function useReplyDifferences(pair: RefObject<HTMLDivElement | null>, original: string, revised: string) {
  preinit("/message-search-highlight.css", { as: "style", precedence: "search" });
  const [marks, setMarks] = useState<Highlight[]>([]);
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    const roots = pair.current?.querySelectorAll(":scope > section > div > .citation-response > .markdown-content");
    if (roots?.length !== 2 || original === revised || original.length + revised.length > 32_768 ||
        typeof CSS === "undefined" || !CSS.highlights || typeof Highlight !== "function") return;
    const [left, right] = roots;
    let frame = 0;
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const before = readable(left, original);
        const after = readable(right, revised);
        const diff = before.text.trim() && after.text.trim() && compareRewrite(before.text, after.text);
        const ranges = diff ? [changedRanges(before, diff.original), changedRanges(after, diff.suggested)] : [];
        setMarks(ranges.some(side => side.length) ? ranges.map(side => new Highlight(...side)) : []);
      });
    }
    // A source resolving can replace an ordinary link with a citation button.
    const observer = new MutationObserver(refresh);
    roots.forEach(root => observer.observe(root, { childList: true, characterData: true, subtree: true }));
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      setMarks([]);
    };
  }, [pair, original, revised]);

  useEffect(() => {
    if (!enabled) return;
    marks.forEach((mark, i) => CSS.highlights.set(names[i], mark));
    return () => marks.forEach((mark, i) => {
      if (CSS.highlights.get(names[i]) === mark) CSS.highlights.delete(names[i]);
    });
  }, [marks, enabled]);

  return { available: marks.length > 0, enabled, toggle: () => setEnabled(value => !value) };
}
