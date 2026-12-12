import { useEffect, useRef, useState } from "react";
import { preinit } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { markdownQuoteRanges } from "@/shared/lib/markdown-dom-range";
import { resultQuoteOffsets, type ResultQuoteLanding } from "./task-result-quote";

export function ResultQuoteLocation({ landing, text }: { landing: ResultQuoteLanding; text: string }) {
  preinit("/message-search-highlight.css", { as: "style", precedence: "search" });
  const zh = useI18n().locale === "zh";
  const status = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState<ResultQuoteLanding | null>(null);
  useEffect(() => {
    const reply = status.current?.closest(".task-result-reply");
    const panel = reply?.closest<HTMLElement>(".task-canvas-body");
    if (!reply || !panel) return;
    let cleanup: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      const offsets = resultQuoteOffsets(text, landing.part);
      const markdown = reply.querySelector(":scope > .citation-response > .markdown-content");
      const ranges = markdown && offsets ? markdownQuoteRanges(markdown, text, offsets.from, offsets.to)
        .filter(range => range.toString().trim() && [...range.getClientRects()].some(rect => rect.width && rect.height)) : [];
      if (!ranges.length) {
        setMissing(landing);
        return;
      }
      setMissing(null);
      if (typeof Highlight !== "undefined" && CSS.highlights) {
        const name = "alcuin-task-quote";
        const highlight = new Highlight(...ranges);
        CSS.highlights.set(name, highlight);
        cleanup = () => {
          if (CSS.highlights.get(name) === highlight) CSS.highlights.delete(name);
        };
      }
      const bounds = panel.getBoundingClientRect();
      const { top } = ranges[0].getBoundingClientRect();
      const { bottom } = ranges.at(-1)!.getBoundingClientRect();
      if (top < bounds.top + 12 || bottom > bounds.bottom - 12) {
        const inset = Math.max(16, (panel.clientHeight - (bottom - top)) / 2);
        panel.scrollTo({ top: panel.scrollTop + top - bounds.top - inset, behavior: "instant" });
      }
    });
    return () => { cancelAnimationFrame(frame); cleanup?.(); };
  }, [landing, text]);

  return <div ref={status} className="task-result-quote-status" role="status">
    {missing === landing && (zh ? "无法在当前结果中准确定位引用的原文。" : "The exact quoted passage could not be located in this result.")}
  </div>;
}
