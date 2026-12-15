"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import Link from "next/link";
import { ArrowUpRight, ChevronDown, Quote, X } from "lucide-react";
import { fromMarkdown } from "mdast-util-from-markdown";
import { memo, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { validatedMarkers } from "../citations/quoted-sources";
import { messagePointer, messagePointerKey } from "../composer-draft-store";
import { messageReferenceHref, type QuestionReturnLocation } from "../message-search-location";
import { ReviewPassage } from "../review-passage";
import { useMessageReview } from "../use-message-review";
import styles from "./answer-passage.module.css";

type Props = {
  part: MessageReferencePart;
  stepLabel?: string;
  question?: QuestionReturnLocation;
  onRemove?: () => void;
  disabled?: boolean;
};

// Format complete inline spans only. Never turn a link or HTML inside a
// clipped passage into another action, or change the saved selection.
const PassageText = memo(function PassageText({ text }: { text: string }) {
  if (!/[*_`]/.test(text)) return text;
  const pieces: ReactNode[] = [];
  let cursor = 0;
  for (const block of fromMarkdown(text).children) {
    if (block.type !== "paragraph") continue;
    for (const node of block.children) {
      const start = node.position?.start.offset, end = node.position?.end.offset;
      if (start === undefined || end === undefined) continue;
      if (node.type === "inlineCode") {
        pieces.push(text.slice(cursor, start), <code key={start}>{node.value}</code>);
      } else if ((node.type === "strong" || node.type === "emphasis") && node.children.every(child => child.type === "text")) {
        const Tag = node.type === "strong" ? "strong" : "em";
        pieces.push(text.slice(cursor, start), <Tag key={start}>{node.children.map(child => child.value).join("")}</Tag>);
      } else continue;
      cursor = end;
    }
  }
  return <>{pieces}{text.slice(cursor)}</>;
});

function preview(part: MessageReferencePart, zh: boolean) {
  const { excerpt, citation_markers } = part;
  if (part.role !== "assistant" || !excerpt.includes("[[cite:")) return excerpt;
  const label = zh ? "[引用]" : "[Citation]";
  const markers = citation_markers && validatedMarkers(excerpt, citation_markers);
  // A legacy snapshot may start inside a code fence. Keep its placeholders inert.
  if (!markers) return excerpt.replace(/\[\[cite:[a-zA-Z0-9_-]{1,128}\]\]/g, label);
  const chars = Array.from(excerpt);
  for (const marker of [...markers].reverse()) chars.splice(marker.start, marker.end - marker.start);
  return chars.join("").trim() || label;
}

export function AnswerPassage(props: Props) {
  const { part } = props;
  return <Passage key={messagePointerKey(part) + part.excerpt} {...props}/>;
}

function Passage({ part, question, stepLabel, onRemove, disabled }: Props) {
  const zh = useI18n().locale === "zh";
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Reading the original can add a second row of sources after the first
  // expansion. Animate the actual content height, including rapid reversals.
  useLayoutEffect(() => {
    const box = body.current;
    const content = box?.firstElementChild;
    if (!box || !content || !window.ResizeObserver || !box.animate) return;
    let height = content.getBoundingClientRect().height;
    let animation: Animation | undefined;
    const observer = new ResizeObserver(() => {
      const next = content.getBoundingClientRect().height;
      if (next === height) return;
      const start = animation?.playState === "running" ? box.getBoundingClientRect().height : height;
      animation?.cancel();
      height = next;
      if (start && next && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        animation = box.animate([{ height: start + "px" }, { height: next + "px" }], { duration: 180, easing: "ease-out" });
      }
    });
    observer.observe(content);
    return () => { observer.disconnect(); animation?.cancel(); };
  }, []);
  const id = useId();
  const label = stepLabel || (zh ? "引用原文" : "Quoted passage");
  const action = open ? (zh ? "收起原文" : "Hide original") : (zh ? "核对原文" : "Review original");
  return <div className={styles.passage} data-answer-passage="" lang={zh ? "zh" : "en"} onKeyDown={event => {
    if (!open || event.key !== "Escape" || event.defaultPrevented) return;
    event.stopPropagation();
    // The portalled source dialog owns its native Escape cancellation.
    if (!event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    setOpen(false);
    toggle.current?.focus();
  }}>
    <div className={styles.header}>
      <button type="button" className={styles.toggle} ref={toggle} data-show-passage=""
        aria-label={action + " · " + label} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <Quote size={14} aria-hidden/><span title={label}>{label}</span>
        <span className={styles.action}><span>{action}</span><ChevronDown size={15} aria-hidden/></span>
      </button>
      {onRemove && <button type="button" className={styles.remove} data-remove-passage=""
        disabled={disabled} onClick={() => onRemove()}>
        <X size={14} aria-hidden/>{zh ? "移除" : "Remove"}
      </button>}
    </div>
    <div id={id} ref={body} className={styles.body}>
      <div>{open ? <Reading part={part} question={question} zh={zh} onNavigate={() => setOpen(false)}/> : <div dir="auto" className={styles.preview}>
        <PassageText text={preview(part, zh)}/>
      </div>}</div>
    </div>
  </div>;
}

function Reading({ part, question, zh, onNavigate }: Pick<Props, "part" | "question"> & { zh: boolean; onNavigate(): void }) {
  // Passage is keyed by the full selection. Keep the review identity stable
  // when a parent rerenders the same snapshot during typing or polling.
  const [item] = useState(() => ({ rowId: 0, pointer: messagePointer(part), snapshot: part, failure: null }));
  const { source, context, failed, sourcesFailed, retry } = useMessageReview(item, zh);
  const area = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const body = area.current;
    if (!body || !highlight.current) return;
    const rect = highlight.current.getBoundingClientRect();
    body.scrollTop += rect.top - body.getBoundingClientRect().top - Math.max(12, (body.clientHeight - rect.height) / 2);
  }, [source]);
  const unavailable = failed || source?.splitMarker || source?.splitNewline;
  const missing = sourcesFailed || source?.markers.some(marker => !marker.source);
  const verified = source && context && !unavailable;
  return <>
    <div className={styles.reading} ref={area} tabIndex={0} role="region"
      aria-label={zh ? "原文与上下文" : "Passage in context"}>
      {verified ? <>
        {context.has_earlier && <small>{zh ? "前文已省略" : "Earlier text omitted"}</small>}
        <ReviewPassage source={source} threadId={part.thread_id} highlight={highlight}
          renderText={(text, offset) => <PassageText key={"part-" + offset} text={text}/>}/>
        {context.has_later && <small>{zh ? "后文已省略" : "Later text omitted"}</small>}
      </> : <div dir="auto"><PassageText text={preview(part, zh)}/></div>}
      {(unavailable || missing) ? <div className={styles.status} role="status">
        {unavailable ? (zh ? "无法核对原文" : "Couldn’t verify the passage") :
          (zh ? "部分出处暂时无法核对" : "Some sources are unavailable")}
        <button type="button" onClick={() => { area.current?.focus({ preventScroll: true }); retry(); }}>
          {zh ? "重试" : "Retry"}
        </button>
      </div> : !source && <div className={styles.status} role="status">{zh ? "正在加载原文…" : "Loading original…"}</div>}
    </div>
    {verified && question && part.role === "assistant" && part.thread_id === question.threadId && part.run_id !== question.runId &&
      <Link className={styles.fullReply} data-view-full-reply="" href={messageReferenceHref(item.pointer, question)}
        scroll={false} onNavigate={onNavigate}>
        {zh ? "查看完整回复" : "View full reply"}<ArrowUpRight size={14} aria-hidden/>
      </Link>}
  </>;
}
