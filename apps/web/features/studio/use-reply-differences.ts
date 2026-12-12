"use client";

import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { preinit } from "react-dom";
import { replyChanges, type RenderedChange } from "./reply-change-ranges";

const names = ["alcuin-reply-before", "alcuin-reply-after", "alcuin-reply-current"];

function centerChange(anchor: Range | undefined) {
  const scroller = anchor?.startContainer.parentElement?.closest<HTMLElement>("[data-comparison-reading]");
  if (!anchor || !scroller) return;
  const target = anchor.getBoundingClientRect();
  const frame = scroller.getBoundingClientRect();
  const offset = Math.max(0, (frame.height - Math.min(frame.height, target.height)) * .42);
  const top = Math.max(0, Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.scrollTop + target.top - frame.top - offset));
  const distance = top - scroller.scrollTop;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // Avoid flying through pages of text on a long jump.
  const jump = Math.abs(distance) > frame.height;
  scroller.scrollTo({ top, behavior: reduce || jump ? "instant" : "smooth" });
  if (jump && !reduce) {
    scroller.animate([{ opacity: .55, translate: "0 " + Math.sign(distance) * 5 + "px" }, { opacity: 1, translate: "0 0" }],
      { duration: 180, easing: "ease-out" });
  }
}

export function useReplyDifferences(pair: RefObject<HTMLDivElement | null>, original: string, revised: string) {
  preinit("/message-search-highlight.css", { as: "style", precedence: "search" });
  const [changes, setChanges] = useState<RenderedChange[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [index, setIndex] = useState(-1);
  const active = enabled ? changes[index] : undefined;

  useEffect(() => {
    const roots = pair.current?.querySelectorAll(":scope > section > div > .citation-response > .markdown-content");
    if (roots?.length !== 2 || original === revised || original.length + revised.length > 32_768 ||
        typeof CSS === "undefined" || !CSS.highlights || typeof Highlight !== "function") return;
    const [left, right] = roots;
    let frame = 0;
    function refresh() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        setChanges(replyChanges(left, right, original, revised));
      });
    }
    // A source resolving can replace an ordinary link with a citation button.
    const observer = new MutationObserver(refresh);
    roots.forEach(root => observer.observe(root, { childList: true, characterData: true, subtree: true }));
    refresh();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      setChanges([]);
      setIndex(-1);
    };
  }, [pair, original, revised]);

  useEffect(() => {
    if (!enabled || !changes.length) return;
    const marks = [new Highlight(...changes.flatMap(change => change.before.ranges)),
      new Highlight(...changes.flatMap(change => change.after.ranges))];
    marks.forEach((mark, i) => CSS.highlights.set(names[i], mark));
    return () => marks.forEach((mark, i) => {
      if (CSS.highlights.get(names[i]) === mark) CSS.highlights.delete(names[i]);
    });
  }, [changes, enabled]);

  useLayoutEffect(() => {
    if (!active) return;
    const mark = new Highlight(...active.before.ranges, ...active.after.ranges);
    mark.priority = 1;
    CSS.highlights.set(names[2], mark);
    for (const side of [active.before, active.after]) {
      side.block?.setAttribute("data-current-change", "");
      centerChange(side.anchor);
    }
    return () => {
      if (CSS.highlights.get(names[2]) === mark) CSS.highlights.delete(names[2]);
      for (const side of [active.before, active.after]) side.block?.removeAttribute("data-current-change");
    };
  }, [active]);

  return {
    changes, enabled, active, index, setIndex,
    toggle() { setEnabled(value => !value); setIndex(-1); },
    revisit(side: number) { centerChange(side ? active?.after.anchor : active?.before.anchor); },
  };
}
