"use client";

import type { CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";
import { BookOpen, Check, ChevronDown, CornerLeftUp, ExternalLink, Globe2, MessageSquare, Plus, Quote, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useId, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { useI18n } from "@/shared/lib/i18n";
import { AnswerHistoryContext } from "../questions/answer-history-context";
import { answerPosition, answerTitle, type AnswerHistory } from "../questions/answer-history";
import type { DraftCitation } from "../composer-draft-store";
import { AnswerSwitch } from "./answer-switch";
import { OriginalRetrieval } from "./citation-navigation";
import { attachmentPages, citationPageLabel, isHumanAnswerCitation, isInternalCitationUrl, safeSourceUrl, savedAnswer, type CitationSource } from "./citation-model";
import "./citation-evidence.css";

export const CitationFollowupContext = createContext<{
  threadId: string;
  availableSlots: number;
  stageAnswers(snapshots: readonly CitationReferenceMessagePart[]): boolean;
  stage(pointer: CitationReferencePointer): boolean;
  has(pointer: CitationReferencePointer, answerLocator?: string): boolean;
  hasAnswer(runId: string, inputId: string): boolean;
  focusComposer(): void;
} | null>(null);

export function AddCitationReference({ source, onStaged, onAsk, originalAnswer }: {
  source: CitationSource;
  originalAnswer?: boolean;
  onStaged?: () => void;
  onAsk?: (focusComposer: () => void) => void;
}) {
  const context = useContext(CitationFollowupContext);
  const { locale } = useI18n();
  const answers = useContext(AnswerHistoryContext);
  const [error, setError] = useState("");
  if (!context || source.kind === "other" || !source.snippet || !source.runId || !source.eventId) return null;
  const answer = source.answerReference;
  if (source.kind === "human_answer" && (!answer || answer.threadId !== context.threadId)) return null;
  const { has } = context;
  const position = answer && answerPosition(answer, answers);
  const latest = !onAsk && position?.latest;
  const zh = locale === "zh";
  function stage(pointer: CitationReferencePointer) {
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
  function action(row: CitationSource, label: string, selected: string) {
    const pointer = { run_id: row.runId, event_id: row.eventId };
    const added = has(pointer, answer ? row.locator : undefined);
    return <button type="button" onClick={() => stage(pointer)} disabled={added && !onAsk}>
      {added ? <Check size={14}/> : answer ? <Quote size={14}/> : <Plus size={14}/>}
      {onAsk ? (zh ? "就这段追问" : "Ask about this excerpt") : added ? selected : label}
    </button>;
  }
  const original = originalAnswer || position?.role === "original";
  const current = position?.role === "latest";
  const label = original ? (zh ? "引用原回答" : "Quote original answer")
    : current ? (zh ? "引用最新回答" : "Quote latest answer")
    : answer?.original ? (zh ? "引用这次更正" : "Quote this update")
    : answer ? (zh ? "引用我的回答" : "Use my answer") : (zh ? "加入提问" : "Add to question");
  const selected = original ? (zh ? "已选原回答" : "Original selected")
    : current ? (zh ? "已选最新回答" : "Latest selected") : (zh ? "已加入提问" : "Added to question");
  return <div className="citation-followup-action" data-answer={answer ? true : undefined}>
    {action(source, label, selected)}
    {latest && action(latest, zh ? "引用最新回答" : "Quote latest answer", zh ? "已选最新回答" : "Latest selected")}
    {(answer?.truncated || (latest && latest.answerReference?.truncated)) && <span>{zh ? "仅引用前 1200 字" : "First 1,200 characters only"}</span>}
    {error && <small role="alert">{error}</small>}
  </div>;
}

function readableTitle(ref: CitationReferenceMessagePart, threadId: string | null, answers: AnswerHistory, zh: boolean) {
  if (isHumanAnswerCitation(ref.metadata, ref.locator)) {
    const answer = savedAnswer(ref, threadId);
    return answer ? answerTitle(answer, answers, zh) : (zh ? "无法核对这条回答" : "Answer unavailable");
  }
  const filename = ref.metadata.kind === "attachment" ? ref.metadata.filename : null;
  return [filename, ref.label, ref.source].find((value): value is string => typeof value === "string" && Boolean(value.trim()) && !isInternalCitationUrl(value)) || (zh ? "来源" : "Source");
}

function SnapshotBody({ reference, threadId, fromRun }: {
  reference: CitationReferenceMessagePart; threadId: string | null; fromRun?: string | null;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  if (isHumanAnswerCitation(reference.metadata, reference.locator)) {
    const answer = savedAnswer(reference, threadId);
    if (!answer) return <small role="status">{zh ? "无法核对这条回答" : "Answer unavailable"}</small>;
    return <div className="citation-snapshot-body citation-answer-body">
      <p dir="auto">{answer.question}</p>
      <blockquote className="citation-excerpt" dir="auto">{reference.snippet}</blockquote>
      <div className="citation-snapshot-origin">
        {answer.truncated && <strong>{zh ? "仅引用前 1200 字" : "First 1,200 characters only"}</strong>}
        <time dateTime={answer.answeredAt}>{new Date(answer.answeredAt).toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}</time>
        {fromRun && <Link href={{ pathname: "/studio", query: {
          thread: answer.threadId, run: answer.runId, ...(answer.original ? { speaker: "user" } : { question: answer.inputId }),
          fromThread: answer.threadId, fromRun, fromSpeaker: "user",
        } }} scroll={false}><CornerLeftUp size={14} aria-hidden/>{answer.original ? (zh ? "查看更正" : "View update") : (zh ? "查看原提问" : "View original question")}</Link>}
      </div>
    </div>;
  }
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

export function SavedCitationReferences({ references, threadId, runId }: {
  references: CitationReferenceMessagePart[]; threadId: string | null; runId: string | null;
}) {
  const zh = useI18n().locale === "zh";
  const answers = useContext(AnswerHistoryContext);
  return <div className="citation-snapshots">{references.map(ref => {
    const human = isHumanAnswerCitation(ref.metadata, ref.locator);
    const answer = human && savedAnswer(ref, threadId);
    return <details className="citation-snapshot" key={ref.run_id + "/" + ref.event_id}>
      <summary>{human ? <MessageSquare size={14}/> : <Quote size={14}/>}<strong>{readableTitle(ref, threadId, answers, zh)}
        {answer && ` · ${answer.question}`}</strong><ChevronDown size={13}/></summary>
      <SnapshotBody reference={ref} threadId={threadId} fromRun={runId}/>
      {!human && <OriginalRetrieval attachment={ref.metadata.kind === "attachment"} pointer={ref}/>}
    </details>;
  })}</div>;
}

type ReviewProps = {
  threadId: string | null;
  items: DraftCitation[];
  draftKey: string;
  disabled: boolean;
  onRetry(pointer: CitationReferencePointer): void;
  onRemove(pointer: CitationReferencePointer): void;
};

function ReviewDialog({ items, draftKey, threadId, disabled, onRetry, onRemove, trigger, onClose, label }: ReviewProps & {
  trigger: HTMLButtonElement; onClose(): void; label: string;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const context = useContext(CitationFollowupContext);
  const answers = useContext(AnswerHistoryContext);
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  function backToQuestion(removeLast?: () => void) {
    closeThen(() => {
      // The dialog restores its trigger on unmount. Finish that first so it
      // cannot take focus back from the user's draft on the following frame.
      flushSync(onClose);
      removeLast?.();
      context?.focusComposer();
    });
  }
  return createPortal(<dialog ref={dialog} className="citation-review-dialog" aria-label={label} data-closing={closing}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="citation-review-shell">
      <header><h2>{label}</h2><button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={18}/></button></header>
      <div className="citation-review-content">
        {items.map(item => {
          const { pointer, snapshot, failed } = item;
          const answer = snapshot && savedAnswer(snapshot, threadId);
          const latest = answer && answerPosition(answer, answers).latest;
          const title = snapshot ? readableTitle(snapshot, threadId, answers, zh) : (zh ? "引用" : "Source");
          function remove() {
            if (items.length > 1) {
              onRemove(pointer);
              requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("header button")?.focus());
            } else {
              backToQuestion(() => onRemove(pointer));
            }
          }
          return <section className="citation-draft-item" key={pointer.run_id + "/" + pointer.event_id}>
            <div className="citation-review-title"><h3>{title}</h3>
              <button type="button" disabled={disabled} onClick={remove} aria-label={zh ? "移除" + title : "Remove " + title}><X size={15}/></button></div>
            {snapshot ? <SnapshotBody reference={snapshot} threadId={threadId}/> : <small role="status">{failed ? (zh ? "引用加载失败" : "Source unavailable") : (zh ? "正在加载引用…" : "Loading source…")}</small>}
            {latest && !closing && !items.some(row => row.snapshot?.locator === latest.locator) &&
              <AnswerSwitch key={latest.eventId} latest={latest} item={item} draftKey={draftKey}
                disabled={disabled || items.some(row => !row.snapshot && !row.failed)}
                onReplaced={() => requestAnimationFrame(() => dialog.current?.querySelector<HTMLButtonElement>("footer button")?.focus())} />}
            {failed && <button className="citation-review-retry" type="button" disabled={disabled} onClick={() => onRetry(pointer)}>
              <RotateCcw size={14}/>{zh ? "重新加载引用" : "Retry source"}
            </button>}
          </section>;
        })}
      </div>
      <footer><button type="button" onClick={() => backToQuestion()}>{zh ? "返回提问" : "Back to question"}</button></footer>
    </div>
  </dialog>, document.body);
}

export function ComposerCitationReferences(props: ReviewProps) {
  const { locale } = useI18n();
  const context = useContext(CitationFollowupContext);
  const zh = locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const statusId = useId();
  const answers = useContext(AnswerHistoryContext);
  if (!props.items.length) return null;
  const label = zh ? "查看提问来源" : "Review question sources";
  const failed = props.items.some(item => item.failed);
  const titles = props.items.flatMap(item => item.snapshot ? [readableTitle(item.snapshot, props.threadId, answers, zh)] : []);
  const single = props.items.length === 1 ? props.items[0].snapshot : null;
  const answer = single && savedAnswer(single, props.threadId);
  const sourceLabel = zh ? `已选 ${props.items.length} 个来源` : `${props.items.length} selected ${props.items.length === 1 ? "source" : "sources"}`;
  const title = answer ? answerTitle(answer, answers, zh, answer.truncated ? (zh ? "回答节选" : "Answer excerpt") : undefined) : sourceLabel;
  return <div className="citation-review-tray" data-answer={answer ? true : undefined}>
    <button type="button" className="citation-review-launch" aria-label={label} aria-describedby={statusId}
      aria-haspopup="dialog" onClick={event => setTrigger(event.currentTarget)}>
      {answer ? <MessageSquare size={15}/> : <Quote size={14}/>}<strong>{title}</strong>
      <span id={statusId} role="status">{failed ? (zh ? "引用加载失败" : "Source unavailable") : answer
        ? <><span className="visually-hidden">{sourceLabel} </span>{answer.question}</>
        : titles.join(zh ? "、" : ", ")}</span>
      <ChevronDown size={14}/>
    </button>
    {answer && <button type="button" className="citation-remove-answer" disabled={props.disabled}
      aria-label={zh ? "移除引用的回答" : "Remove quoted answer"} onClick={() => {
        props.onRemove(props.items[0].pointer);
        context?.focusComposer();
      }}><X size={15} aria-hidden/></button>}
    {trigger && <ReviewDialog {...props} trigger={trigger} onClose={() => setTrigger(null)} label={label}/>}
  </div>;
}
