"use client";

import type { MessageReferencePointer } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ChevronRight, RotateCcw } from "lucide-react";
import { memo, useContext, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import ReactMarkdown from "react-markdown";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { messagePointer } from "../composer-draft-store";
import { loadRunCitations } from "./citation-access";
import { CitationThreadContext } from "./citation-document";
import { AddCitationReference } from "./citation-followup";
import { citationPageLabel, isInternalCitationUrl, type CitationSource } from "./citation-model";
import { CitationOriginDialog } from "./citation-origin";
import { replyExcerptPreview } from "./portable-citations";
import { quotedSources, verifiedQuoteMarkers } from "./quoted-sources";
import styles from "./quoted-passage.module.css";

type Props = {
  pointer: MessageReferencePointer;
  text: string;
  active: boolean;
  className?: string;
  onLeave?: () => void;
};
type Result = "loading" | "unavailable" | "error" | ReturnType<typeof quotedSources>;
type OpenRecord = { trigger: HTMLButtonElement; source: CitationSource };

function sourceName(source: CitationSource, zh: boolean) {
  return [source.title, source.publisher].find(value => value && !isInternalCitationUrl(value)) ||
    (zh ? "未命名来源" : "Untitled source");
}

export function quotedSourceProps(source: CitationSource, zh: boolean, show: (record: OpenRecord) => void) {
  return {
    type: "button" as const, "aria-haspopup": "dialog" as const,
    "aria-label": (zh ? "查看原回答来源 " : "Open cited source ") + source.number + " · " + sourceName(source, zh),
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => show({ trigger: event.currentTarget, source }),
  };
}

export function QuoteSourceList({ sources, show, open }: {
  sources: CitationSource[]; show: (record: OpenRecord) => void; open: boolean;
}) {
  const zh = useI18n().locale === "zh";
  if (!sources.length) return null;
  const label = zh ? "这段话的来源" : "Cited in this passage";
  return <div className={styles.sources} role="group" aria-label={label}
    data-origin-open={open ? "true" : undefined}>
    <small>{label}</small>
    {sources.map(source => {
      const detail = source.kind === "web" ? source.publisher :
        [source.kind === "attachment" ? (zh ? "对话文件" : "File") : (zh ? "知识库" : "Knowledge"),
          citationPageLabel(source, zh)].filter(Boolean).join(" · ");
      const name = sourceName(source, zh);
      return <button key={source.eventId} {...quotedSourceProps(source, zh, show)} className={styles.row}>
        <span className={styles.number}>{source.number}</span>
        <span className={styles.name}>{name}{detail && detail !== name && <small>{detail}</small>}</span>
        <ChevronRight aria-hidden size={15}/>
      </button>;
    })}
  </div>;
}

// Keep the original inline button mounted while the source dialog owns focus.
const PassageText = memo(function PassageText({ result, zh, show }: {
  result: ReturnType<typeof quotedSources>; zh: boolean; show: (record: OpenRecord) => void;
}) {
  return <ReactMarkdown skipHtml unwrapDisallowed
    allowedElements={["p", "strong", "em", "ol", "ul", "li", "code", "pre", "a", "br", "h1", "h2", "h3", "h4", "h5", "h6"]}
    components={{ a: ({ children, node, href }) => {
      const source = result.links.get(node?.position?.start.offset ?? -1);
      return source && href === "#quoted-source-" + source.number
        ? <button {...quotedSourceProps(source, zh, show)} className={styles.marker}>{source.number}</button>
        : <>{children}</>;
    } }}>{result.markdown}</ReactMarkdown>;
});

export function QuotedPassage(props: Props) {
  const { pointer, text, active, className } = props;
  if (pointer.role !== "assistant" || !/\[\[cite:[a-zA-Z0-9_-]{1,128}\]\]/.test(text)) {
    return <blockquote className={className}>{text}</blockquote>;
  }
  if (!active) return <blockquote className={className}>{replyExcerptPreview(text)}</blockquote>;
  return <TraceablePassage key={JSON.stringify([messagePointer(pointer), text])} {...props}/>;
}

function TraceablePassage({ pointer, text, className, onLeave }: Props) {
  const zh = useI18n().locale === "zh";
  const destination = useContext(CitationThreadContext);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result>("loading");
  const [open, setOpen] = useState<OpenRecord | null>(null);
  const { thread_id, run_id, start, end } = pointer;
  const fallback = useMemo(() => replyExcerptPreview(text), [text]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const original = { thread_id, run_id, start, end, role: "assistant" as const };
    async function read() {
      try {
        const context = await alcuinApi.getMessageReferenceContext(original, signal);
        if (signal.aborted) return;
        const markers = verifiedQuoteMarkers(original, text, context);
        if (!markers) return setResult("unavailable");
        const events = markers.length ? await loadRunCitations(run_id) : [];
        if (!signal.aborted) setResult(quotedSources(text, markers, run_id, events));
      } catch (error) {
        if (!signal.aborted) setResult(error instanceof AlcuinApiError && [403, 404, 422].includes(error.status)
          ? "unavailable" : "error");
      }
    }
    // A transient mount must not start a second read or consume a retry.
    queueMicrotask(() => { if (!signal.aborted) void read(); });
    return () => controller.abort();
  }, [thread_id, run_id, start, end, text, attempt]);

  const unavailable = zh ? "有来源无法核对，请查看原消息。" : "Some sources could not be verified. Check the original message.";
  if (typeof result === "string") return <>
    <blockquote className={className}>{result === "loading" ? fallback : text}</blockquote>
    <div className={styles.status} role="status">
      {result === "loading" ? (zh ? "正在核对出处…" : "Checking sources…") : result === "unavailable" ? unavailable :
        <>{zh ? "暂时无法加载出处" : "Couldn’t load sources"}
          <button type="button" onClick={() => { setResult("loading"); setAttempt(n => n + 1); }}>
            <RotateCcw size={14} aria-hidden/>{zh ? "重试" : "Retry"}
          </button></>}
    </div>
  </>;
  if (!result.sources.length && !result.missing) return <blockquote className={className}>{text}</blockquote>;

  return <>
    <blockquote className={[className, styles.quote].filter(Boolean).join(" ")}>
      <PassageText result={result} zh={zh} show={setOpen}/>
    </blockquote>
    <QuoteSourceList sources={result.sources} show={setOpen} open={!!open}/>
    {result.missing && <div className={styles.status} role="status">{unavailable}</div>}
    {open && <CitationOriginDialog threadId={thread_id} trigger={open.trigger} onClose={() => setOpen(null)}
      pointer={{ run_id, event_id: open.source.eventId }} attachment={open.source.kind === "attachment"} direct={!open.source.reused}
      footerAction={destination === thread_id && <AddCitationReference source={open.source} onStaged={() => {
        flushSync(() => setOpen(null));
        onLeave?.();
      }}/>}/>}
  </>;
}
