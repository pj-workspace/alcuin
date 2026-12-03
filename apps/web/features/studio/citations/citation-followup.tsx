"use client";

import type { CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";
import { BookOpen, Check, ChevronDown, ExternalLink, Globe2, Plus, Quote, RotateCcw, X } from "lucide-react";
import { createContext, useContext, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { useI18n } from "@/shared/lib/i18n";
import { OriginalRetrieval } from "./citation-navigation";
import { attachmentPages, citationPageLabel, isInternalCitationUrl, safeSourceUrl, type CitationSource } from "./citation-model";
import "./citation-evidence.css";

export const CitationFollowupContext = createContext<{
  stage(pointer: CitationReferencePointer): boolean;
  has(pointer: CitationReferencePointer): boolean;
  focusComposer(): void;
} | null>(null);

export function AddCitationReference({ source, onStaged, onAsk }: {
  source: CitationSource;
  onStaged?: () => void;
  onAsk?: (focusComposer: () => void) => void;
}) {
  const context = useContext(CitationFollowupContext);
  const { locale } = useI18n();
  const [error, setError] = useState("");
  if (!context || source.kind === "human_answer" || source.kind === "other" || !source.snippet || !source.runId || !source.eventId) return null;
  const pointer = { run_id: source.runId, event_id: source.eventId };
  const added = context.has(pointer);
  const zh = locale === "zh";
  function stage() {
    if (!context) return;
    setError("");
    try {
      if (context.stage(pointer)) {
        if (onAsk) onAsk(context.focusComposer);
        else {
          onStaged?.();
          requestAnimationFrame(context.focusComposer);
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : zh ? "暂时无法加入这条引用。" : "Could not add this source.");
    }
  }
  return <div className="citation-followup-action">
    <button type="button" onClick={stage} disabled={added && !onAsk}>
      {added ? <Check size={14}/> : <Plus size={14}/>}
      {onAsk ? (zh ? "就这段追问" : "Ask about this excerpt") : added ? (zh ? "已加入提问" : "Added to question") : (zh ? "加入提问" : "Add to question")}
    </button>
    {error && !added && <small role="alert">{error}</small>}
  </div>;
}

function readableTitle(ref: CitationReferenceMessagePart, zh: boolean) {
  const filename = ref.metadata.kind === "attachment" ? ref.metadata.filename : null;
  return [filename, ref.label, ref.source].find((value): value is string => typeof value === "string" && Boolean(value.trim()) && !isInternalCitationUrl(value)) || (zh ? "来源" : "Source");
}

function SnapshotBody({ reference }: { reference: CitationReferenceMessagePart }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const knowledge = reference.metadata.kind === "knowledge" || reference.locator.startsWith("knowledge://");
  const attachment = reference.metadata.kind === "attachment";
  const url = attachment ? null : safeSourceUrl(reference.locator) ?? safeSourceUrl(reference.metadata.source_uri);
  const kind = attachment ? (zh ? "对话文件" : "Conversation file") : knowledge ? (zh ? "知识库" : "Knowledge") : (zh ? "网页" : "Web");
  const time = new Date(reference.retrieved_at);
  const page = reference.metadata.page_number ?? reference.metadata.page;
  const attachmentPage = attachment ? citationPageLabel(attachmentPages(reference.metadata), zh) : "";
  const source = reference.source;
  return <div className="citation-snapshot-body">
    <div className="citation-snapshot-origin">
      <span>{knowledge || attachment ? <BookOpen size={13}/> : <Globe2 size={13}/>} {kind}</span>
      {!attachment && source && source !== reference.label && !source.startsWith("knowledge://") && <span>{source}</span>}
      {attachmentPage && <span>{attachmentPage}</span>}
      {!attachment && typeof page === "number" && <span>{zh ? "页码" : "Page"} {page}</span>}
    </div>
    <blockquote className="citation-excerpt">{reference.snippet}</blockquote>
    <div className="citation-snapshot-origin">
      {!Number.isNaN(time.valueOf()) && <time dateTime={reference.retrieved_at}>{attachment ? (zh ? "首次引用" : "First cited") : (zh ? "原检索时间" : "Originally retrieved")} {new Intl.DateTimeFormat(zh ? "zh-CN" : "en", {dateStyle: "medium", timeStyle: "short"}).format(time)}</time>}
      {url && <a href={url} target="_blank" rel="noreferrer noopener"><ExternalLink size={12}/>{zh ? "打开原文" : "Open original"}</a>}
    </div>
  </div>;
}

export function SavedCitationReferences({ references }: { references: CitationReferenceMessagePart[] }) {
  const { locale } = useI18n();
  return <div className="citation-snapshots">{references.map(ref =>
    <details className="citation-snapshot" key={ref.run_id + "/" + ref.event_id}>
      <summary><Quote size={14}/><strong>{readableTitle(ref, locale === "zh")}</strong><ChevronDown size={13}/></summary>
      <SnapshotBody reference={ref}/>
      <OriginalRetrieval attachment={ref.metadata.kind === "attachment"} pointer={ref}/>
    </details>)}</div>;
}

type ReviewProps = {
  items: { pointer: CitationReferencePointer; snapshot: CitationReferenceMessagePart | null; failed: boolean }[];
  disabled: boolean;
  onRetry(pointer: CitationReferencePointer): void;
  onRemove(pointer: CitationReferencePointer): void;
};

function ReviewDialog({ items, disabled, onRetry, onRemove, trigger, onClose, label }: ReviewProps & {
  trigger: HTMLButtonElement; onClose(): void; label: string;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const context = useContext(CitationFollowupContext);
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  function backToQuestion() {
    closeThen(() => {
      onClose();
      if (context) requestAnimationFrame(context.focusComposer);
    });
  }
  return createPortal(<dialog ref={dialog} className="citation-review-dialog" aria-label={label} data-closing={closing}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="citation-review-shell">
      <header><h2>{label}</h2><button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={18}/></button></header>
      <div className="citation-review-content">
        {items.map(({ pointer, snapshot, failed }) => {
          const title = snapshot ? readableTitle(snapshot, zh) : (zh ? "引用" : "Source");
          function remove() {
            if (items.length > 1) {
              onRemove(pointer);
              requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("header button")?.focus());
            } else {
              closeThen(() => { onClose(); onRemove(pointer); if (context) requestAnimationFrame(context.focusComposer); });
            }
          }
          return <section className="citation-draft-item" key={pointer.run_id + "/" + pointer.event_id}>
            <div className="citation-review-title"><h3>{title}</h3>
              <button type="button" disabled={disabled} onClick={remove} aria-label={zh ? "移除" + title : "Remove " + title}><X size={15}/></button></div>
            {snapshot ? <SnapshotBody reference={snapshot}/> : <small role="status">{failed ? (zh ? "引用加载失败" : "Source unavailable") : (zh ? "正在加载引用…" : "Loading source…")}</small>}
            {failed && <button className="citation-review-retry" type="button" disabled={disabled} onClick={() => onRetry(pointer)}>
              <RotateCcw size={14}/>{zh ? "重新加载引用" : "Retry source"}
            </button>}
          </section>;
        })}
      </div>
      <footer><button type="button" onClick={backToQuestion}>{zh ? "返回提问" : "Back to question"}</button></footer>
    </div>
  </dialog>, document.body);
}

export function ComposerCitationReferences(props: ReviewProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const statusId = useId();
  if (!props.items.length) return null;
  const label = zh ? "查看提问来源" : "Review question sources";
  const failed = props.items.some(item => item.failed);
  const titles = props.items.flatMap(item => item.snapshot ? [readableTitle(item.snapshot, zh)] : []);
  return <>
    <button type="button" className="citation-review-launch" aria-label={label} aria-describedby={statusId}
      aria-haspopup="dialog" onClick={event => setTrigger(event.currentTarget)}>
      <Quote size={14}/><strong>{zh ? `已选 ${props.items.length} 个来源` : `${props.items.length} selected ${props.items.length === 1 ? "source" : "sources"}`}</strong>
      <span id={statusId} role="status">{failed ? (zh ? "引用加载失败" : "Source unavailable") : titles.join(zh ? "、" : ", ")}</span>
      <ChevronDown size={14}/>
    </button>
    {trigger && <ReviewDialog {...props} trigger={trigger} onClose={() => setTrigger(null)} label={label}/>}
  </>;
}
