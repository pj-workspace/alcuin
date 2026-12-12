"use client";

import { useState, type ReactNode, type RefObject } from "react";
import { useI18n } from "@/shared/lib/i18n";
import type { CitationSource } from "./citations/citation-model";
import type { reviewSelection } from "./citations/citation-selection";
import { QuoteSourceList, quotedSourceProps } from "./citations/quoted-passage";
import { CitationOriginDialog } from "./citations/citation-origin";
import styles from "./message-excerpts.module.css";

type OpenRecord = { trigger: HTMLButtonElement; source: CitationSource };

export function ReviewPassage({ source, threadId, highlight, renderText = text => text }: {
  source: ReturnType<typeof reviewSelection>; threadId: string; highlight: RefObject<HTMLElement | null>;
  renderText?: (text: string, offset: number) => ReactNode;
}) {
  const zh = useI18n().locale === "zh";
  const [open, setOpen] = useState<OpenRecord | null>(null);
  const { text, markers, initialStart, initialEnd } = source;
  const linked = markers.flatMap(({ start, end, source }) =>
    source && ["web", "attachment", "knowledge"].includes(source.kind) ? [{ start, end, source }] : []);
  const selected = new Set(linked.filter(m => m.start >= initialStart && m.end <= initialEnd).map(m => m.source));
  function section(from: number, to: number) {
    const parts: ReactNode[] = [];
    let cursor = from;
    for (const marker of linked) {
      if (marker.start < from || marker.end > to) continue;
      const cite = marker.source;
      parts.push(renderText(text.slice(cursor, marker.start), cursor));
      parts.push(<button {...quotedSourceProps(cite, zh, setOpen)} key={marker.start}
        className={styles.sourceNumber}>{cite.number}</button>);
      cursor = marker.end;
    }
    parts.push(renderText(text.slice(cursor, to), cursor));
    return parts;
  }
  return <>
    <p className={styles.original}>{section(0, initialStart)}<mark ref={highlight}>{section(initialStart, initialEnd)}</mark>{section(initialEnd, text.length)}</p>
    <QuoteSourceList sources={[...selected]} show={setOpen} open={!!open}/>
    {open && <CitationOriginDialog threadId={threadId} trigger={open.trigger} onClose={() => setOpen(null)}
      pointer={{ run_id: open.source.runId, event_id: open.source.eventId }}
      attachment={open.source.kind === "attachment"} direct={!open.source.reused}/>}
  </>;
}
