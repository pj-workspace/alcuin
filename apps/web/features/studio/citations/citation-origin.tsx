"use client";

import type { CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ArrowRight, ExternalLink, History, RotateCcw, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { attachmentPages, citationPageLabel, safeSourceUrl } from "./citation-model";
import { CitationPassageExcerpt } from "./citation-passage";
import "./citation-evidence.css";
import "./citation-origin.css";

type Props = {
  threadId: string;
  pointer: CitationReferencePointer;
  direct?: boolean;
  attachment?: boolean;
  canTravel?(reference: CitationReferenceMessagePart): boolean;
  onTravel?(reference: CitationReferenceMessagePart, trigger: HTMLButtonElement): void;
};
type Origin = Awaited<ReturnType<typeof alcuinApi.citationOrigin>>;
type LoadState = { status: "pending" | "failed" | "unavailable" } | { status: "ready"; origin: Origin };

function OriginDetails({ origin, zh, threadId, pointer }: { origin: Origin; zh: boolean; threadId: string; pointer: CitationReferencePointer }) {
  const { question, reference } = origin;
  const attachment = reference.metadata.kind === "attachment";
  const url = attachment ? null : safeSourceUrl(reference.locator) ?? safeSourceUrl(reference.metadata.source_uri);
  const names = (attachment ? [typeof reference.metadata.filename === "string" ? reference.metadata.filename : reference.label, zh ? "对话文件" : "Conversation file"] : [reference.label, reference.source]).map(value => value.trim())
    .filter(value => value && !/[a-z][a-z\d+.-]*:\/\//i.test(value));
  const source = [...new Set(names)].join(" · ") || (url && new URL(url).hostname);
  const page = reference.metadata.page_number ?? reference.metadata.page;
  const chunk = reference.metadata.chunk_index;
  const hasKnowledgeLocation = reference.locator.startsWith("knowledge://") && typeof chunk === "number" &&
    typeof reference.metadata.source_id === "string" && typeof reference.metadata.document_id === "string";
  const location = [
    source,
    attachment ? citationPageLabel(attachmentPages(reference.metadata), zh) : typeof page === "number" && page > 0 ? (zh ? `第 ${page} 页` : `Page ${page}`) : null,
    typeof chunk === "number" ? (zh ? `片段 ${chunk + 1}` : `Passage ${chunk + 1}`) : null,
  ].filter(Boolean).join(" · ");
  const time = new Date(reference.retrieved_at);
  const unknown = zh ? "未记录" : "Not recorded";
  return <dl className="citation-origin-details">
    <div className="citation-origin-question">
      <dt>{origin.task_step ? (zh ? "任务步骤" : "Task step") : (zh ? "原始问题" : "Original question")}</dt>
      <dd>{origin.task_step ? <><strong>{origin.task_step.title}</strong><small>{origin.task_step.goal}</small></> : question || unknown}</dd>
    </div>
    <div><dt>{zh ? "出处" : "Source"}</dt><dd>{location || unknown}
      {url && <a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13}/>{zh ? "打开原文" : "Open original"}</a>}
    </dd></div>
    <div><dt>{attachment ? (zh ? "首次引用" : "First cited") : (zh ? "首次检索时间" : "Retrieved at")}</dt><dd>{Number.isNaN(time.valueOf()) ? unknown :
      <time dateTime={reference.retrieved_at}>{new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(time)}</time>}</dd></div>
    {(attachment || hasKnowledgeLocation) && reference.snippet
      ? <CitationPassageExcerpt threadId={threadId} pointer={pointer} snippet={reference.snippet} title={names[0]} zh={zh} />
      : <div><dt>{zh ? "摘录" : "Excerpt"}</dt><dd>{reference.snippet ? <blockquote>{reference.snippet}</blockquote> : unknown}</dd></div>}
  </dl>;
}

export function CitationOriginDialog({ threadId, pointer, direct, attachment, onTravel, canTravel, trigger, onClose, footerAction }: Props & {
  trigger: HTMLButtonElement; onClose(): void; footerAction?: ReactNode;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const recordName = attachment ? (zh ? "引用记录" : "Citation record") : direct ? (zh ? "检索记录" : "Retrieval record") : (zh ? "首次检索" : "Original retrieval");
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "pending" });
  const { run_id, event_id } = pointer;
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const origin = await alcuinApi.citationOrigin(threadId, { run_id, event_id }, controller.signal);
        if (!controller.signal.aborted) setState({ status: "ready", origin });
      } catch (cause) {
        if (!controller.signal.aborted) {
          const unavailable = cause instanceof AlcuinApiError && [403, 404, 422].includes(cause.status);
          setState({ status: unavailable ? "unavailable" : "failed" });
        }
      }
    });
    return () => controller.abort();
  }, [threadId, run_id, event_id, attempt]);

  function travel() {
    if (!onTravel || state.status !== "ready") return;
    closeThen(() => {
      // Complete native dialog cleanup and focus restoration before moving within the conversation.
      flushSync(onClose);
      onTravel(state.origin.reference, trigger);
    });
  }
  return createPortal(<dialog ref={dialog} aria-labelledby={titleId} className="citation-review-dialog citation-origin-dialog"
    data-closing={closing} onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="citation-review-shell">
      <header><h2 id={titleId} ref={heading} tabIndex={-1}>{recordName}</h2>
        <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={18}/></button></header>
      <div className="citation-origin-content">
        {state.status === "pending" && <p role="status">{attachment ? (zh ? "正在读取引用记录…" : "Loading citation record…") : zh ? "正在读取检索记录…" : "Loading retrieval record…"}</p>}
        {state.status === "unavailable" && <p role="status">{attachment ? (zh ? "无法查看引用记录，仍可阅读保存的段落。" : "The citation record is unavailable. The saved passage is still available.") : direct
          ? (zh ? "无法查看这条检索记录。返回后仍可查看已保存的摘录。" : "This retrieval record is unavailable. Go back to read the saved excerpt.")
          : (zh ? "无法查看首次检索记录。历史摘录仍保留在对话中。" : "The original retrieval is unavailable. The saved excerpt is still in the conversation.")}</p>}
        {state.status === "failed" && <><p role="alert">{attachment ? (zh ? "未能加载引用记录。" : "Could not load the citation record.") : zh ? "未能加载检索记录。" : "Could not load the retrieval record."}</p>
          <button type="button" onClick={() => {
            heading.current?.focus({ preventScroll: true });
            setState({ status: "pending" });
            setAttempt(value => value + 1);
          }}>
            <RotateCcw size={14}/>{zh ? "重试" : "Retry"}</button></>}
        {state.status === "ready" && <OriginDetails origin={state.origin} zh={zh} threadId={threadId} pointer={pointer}/>}
      </div>
      <footer><button type="button" onClick={close}>{zh ? "返回原处" : "Go back"}</button>
        {state.status === "ready" && footerAction}
        {onTravel && state.status === "ready" && (canTravel?.(state.origin.reference) ?? true) && <button type="button" onClick={travel}>{zh ? "在对话中查看" : "Show in conversation"}<ArrowRight size={14}/></button>}</footer>
    </div>
  </dialog>, document.body);
}

export function CitationOriginButton(props: Props) {
  const { locale } = useI18n();
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  return <>
    <button type="button" className="citation-origin-launch" aria-haspopup="dialog" aria-expanded={Boolean(trigger)} onClick={event => setTrigger(event.currentTarget)}>
      <History size={14}/>{props.attachment ? (locale === "zh" ? "查看引用记录" : "View citation record") : props.direct
        ? (locale === "zh" ? "查看检索记录" : "View retrieval record")
        : (locale === "zh" ? "查看首次检索" : "View original retrieval")}
    </button>
    {trigger && <CitationOriginDialog key={JSON.stringify([props.threadId, props.pointer.run_id, props.pointer.event_id])}
      {...props} trigger={trigger} onClose={() => setTrigger(null)}/>}
  </>;
}
