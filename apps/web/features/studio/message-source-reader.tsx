"use client";

import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { messageReferenceHref } from "./message-search-location";
import { sentenceSelection } from "./message-source-selection";
import { ReviewPassage } from "./review-passage";
import { selectVisibleRange, useQuoteField } from "./use-quote-field";
import { useMessageReview } from "./use-message-review";
import { useTaskQuote } from "./tasks/task-quote-context";
import { useReplyPairLabels } from "./questions/answer-history-context";
import styles from "./message-excerpts.module.css";

export function MessageSourceReader({ item, items, pairedRevision, onMove, draftKey, onClose }: {
  items: DraftMessageReference[]; pairedRevision?: string; onMove: (item: DraftMessageReference) => void;
  item: DraftMessageReference; draftKey: string; onClose: (key: string) => void;
}) {
  const zh = useI18n().locale === "zh";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const previousPage = useRef<HTMLButtonElement>(null);
  const nextPage = useRef<HTMLButtonElement>(null);
  const readingArea = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);
  const pending = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const [closing, setClosing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const { source, context, failed, sourcesFailed, retry } = useMessageReview(item, zh);
  const [direction, setDirection] = useState<"next" | "previous" | null>(null);
  const scrollPositions = useRef(new Map<number, number>());
  const index = items.indexOf(item);
  const multiple = items.length > 1 && items.every(entry => entry.snapshot);
  const [editing, setEditing] = useState(false);
  const [range, setRange] = useState([0, 0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  useQuoteField(field, editing, (start, end) => {
    if (stopped.current || (range[0] === start && range[1] === end)) return;
    if (pending.current) {
      pending.current.abort();
      setSaving(false);
      setCommitting(false);
    }
    setRange([start, end]);
    setError("");
  });
  const key = messagePointerKey(item.pointer);
  useLayoutEffect(() => {
    const element = dialog.current!;
    stopped.current = false;
    element.showModal();
    return () => { stopped.current = true; pending.current?.abort(); element.close(); };
  }, []);
  function move(delta: 1 | -1) {
    if (!multiple || editing || stopped.current || pending.current) return;
    const next = items[index + delta];
    if (!next) return;
    if (readingArea.current && source) scrollPositions.current.set(item.rowId, readingArea.current.scrollTop);
    setError("");
    setDirection(delta === 1 ? "next" : "previous");
    onMove(next);
  }
  useLayoutEffect(() => {
    if (!source) return;
    if (editing && field.current) {
      selectVisibleRange(field.current, source.initialStart, source.initialEnd);
      setRange([source.initialStart, source.initialEnd]);
    } else if (readingArea.current && highlight.current) {
      const area = readingArea.current;
      const previous = scrollPositions.current.get(item.rowId);
      if (previous !== undefined) {
        area.scrollTop = previous;
        return;
      }
      const rect = highlight.current.getBoundingClientRect();
      const inset = Math.max(12, (area.clientHeight - rect.height) / 2);
      area.scrollTop += rect.top - area.getBoundingClientRect().top - inset;
    }
  }, [source, editing, item.rowId, field]);
  function cancel() {
    if (stopped.current) return;
    stopped.current = true;
    pending.current?.abort();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) onClose(key);
    else setClosing(true);
  }
  useEffect(() => {
    if (!closing) return;
    const timer = window.setTimeout(() => onClose(key), 130);
    return () => window.clearTimeout(timer);
  }, [closing, key, onClose]);
  const start = source?.offsets[range[0]] ?? -1;
  const end = source?.offsets[range[1]] ?? -1;
  const length = end - start;
  const blank = !source?.text.slice(range[0], range[1]).trim();
  const ambiguous = source && (source.splitNewline || source.splitMarker) && range[0] === source.initialStart && range[1] === source.initialEnd;
  const invalidEdge = start < 0 || end < 0;
  const valid = !ambiguous && !blank && !invalidEdge && length > 0 && length <= 1200;
  const selectionStatus = invalidEdge || (ambiguous && source?.splitMarker) ?
    (zh ? "请完整选取字符或引用编号。" : "Select whole characters or citation numbers.") :
    ambiguous ? (zh ? "原选段在换行符中间结束或开始，请重新选择范围。" : "The original selection splits a line break. Choose a new range.") :
    blank ? (zh ? "请选择含有文字的片段。" : "Select a passage containing text.") :
    length > 1200 ? (zh ? `已选 ${length} 字，最多可选 1200 字。` : `${length} characters selected. Select at most 1200.`) :
    (zh ? `已选 ${length} / 1200 字` : `${length} / 1200 characters selected`);
  function selectSentence() {
    const input = field.current;
    if (!input || !source || !context) return;
    const sentence = sentenceSelection(source.text, input.selectionStart, input.selectionEnd, input.selectionDirection,
      zh ? "zh" : "en", context.has_earlier, context.has_later);
    input.focus({ preventScroll: true });
    if (sentence === "clipped") {
      setError(zh ? "这句话超出了预览范围，可手动选取可见文字或查看完整原消息。" :
        "This sentence extends beyond the preview. Select the visible text manually or open the full original message.");
      return;
    }
    if (!sentence) {
      setError(zh ? "请先将光标移到要选的句子中。" : "Place the cursor in the sentence you want to select.");
      return;
    }
    selectVisibleRange(input, ...sentence);
    setRange(sentence);
    setError("");
  }
  async function save() {
    if (!context || !valid || pending.current || stopped.current) return;
    const input = field.current;
    if (!input) return;
    if (input.selectionStart !== range[0] || input.selectionEnd !== range[1]) {
      setRange([input.selectionStart, input.selectionEnd]);
      return;
    }
    const request = new AbortController();
    pending.current = request;
    setError(""); setSaving(true);
    const base = context.reference.start - [...context.before].length;
    const pointer = { ...item.pointer, start: base + start, end: base + end };
    try {
      const part = await alcuinApi.previewMessageReference(pointer, request.signal);
      if (request.signal.aborted || stopped.current) return;
      const original = context.before + context.reference.excerpt + context.after;
      if (messagePointerKey(part) !== messagePointerKey(pointer) || part.excerpt !== [...original].slice(start, end).join("")) throw new Error();
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        setCommitting(true);
        await new Promise(resolve => window.setTimeout(resolve, 130));
        if (request.signal.aborted || stopped.current) return;
        setCommitting(false);
      }
      if (composerDrafts.replaceMessage(draftKey, item, part)) onClose(messagePointerKey(part));
      else setError(zh ? "草稿已更改，或已包含相同选段。" : "The draft changed or already contains this selection.");
    } catch {
      if (!request.signal.aborted) setError(zh ? "无法确认选段，请重试。" : "Couldn’t verify the excerpt. Try again.");
    } finally {
      pending.current = null;
      if (!request.signal.aborted) setSaving(false);
    }
  }
  const title = zh ? "核对原文" : "Review original";
  const snapshot = item.snapshot;
  const step = useTaskQuote(snapshot)?.origin;
  const labels = useReplyPairLabels(pairedRevision, zh);
  const speaker = labels ? labels[pairedRevision === item.pointer.run_id ? 1 : 0]
    : snapshot?.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  const subtitle = step ? (zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`) + " · " + step.title : snapshot?.thread_title;
  const destination = zh ? "在新标签页查看原消息" : "Open original in new tab";
  return <dialog ref={dialog} aria-labelledby={titleId} className={styles.reader} data-closing={closing || committing}
    onKeyDown={event => {
      if (editing || !multiple || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        !event.currentTarget.contains(event.target as Node) || !window.getSelection()?.isCollapsed) return;
      if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
        event.preventDefault();
        // A focused source button belongs to the outgoing page.
        const forward = event.key === "ArrowRight";
        (forward ? nextPage : previousPage).current?.focus({ preventScroll: true });
        move(forward ? 1 : -1);
      }
    }}
    onCancel={event => { if (event.target === event.currentTarget) { event.preventDefault(); cancel(); } }}
    onClick={event => { if (event.target === dialog.current) {
      const r = dialog.current.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) cancel();
    } }}>
    <header>
      <div className={styles.readerTop}>
        <h2 id={titleId}>{title}</h2>
        {multiple && <div className={styles.pager} role="group" aria-label={zh ? "切换引文" : "Browse excerpts"}>
          <button ref={previousPage} type="button" aria-label={zh ? "上一段引文" : "Previous excerpt"} disabled={editing}
            aria-disabled={index === 0} onClick={() => move(-1)}><ChevronLeft size={17}/></button>
          <span aria-live="polite" aria-atomic="true">{index + 1} / {items.length}</span>
          <button ref={nextPage} type="button" aria-label={zh ? "下一段引文" : "Next excerpt"} disabled={editing}
            aria-disabled={index === items.length - 1} onClick={() => move(1)}><ChevronRight size={17}/></button>
        </div>}
        <button type="button" onClick={cancel} aria-label={zh ? "关闭" : "Close"}><X size={18}/></button>
      </div>
      <div className={styles.attribution} aria-live="polite">
        <a className={styles.sourceLink} href={messageReferenceHref(item.pointer)} target="_blank" rel="noopener noreferrer"
          aria-label={destination} title={destination}><span>{subtitle}</span><ExternalLink size={14} aria-hidden="true"/></a>
        {snapshot && <small><strong>{speaker}</strong> · <time dateTime={snapshot.created_at}>{new Date(snapshot.created_at).toLocaleString(zh ? "zh-CN" : "en-US", { dateStyle: "medium", timeStyle: "short" })}</time></small>}
      </div>
    </header>
    <div ref={readingArea} className={styles.readerBody} key={item.rowId} data-direction={direction}>
      {!context && (failed ? <><p role="alert">{zh ? "无法加载原文。" : "Couldn’t load the original message."}</p>
        <button type="button" onClick={retry}>{zh ? "重试" : "Retry"}</button></> :
        <p role="status" className={styles.loading}>{zh ? "正在加载原文…" : "Loading original message…"}</p>)}
      {context && source && <>
        {context.has_earlier && <small>{zh ? "前文已省略" : "Earlier text omitted"}</small>}
        {editing ? <><textarea ref={field} readOnly value={source.text} aria-label={zh ? "选择原文" : "Select source text"}/>
          <div className={styles.selectionTools}><small role="status">{selectionStatus}</small>
            {typeof Intl.Segmenter === "function" && <button type="button" disabled={saving} onClick={selectSentence}>{zh ? "选整句" : "Select sentence"}</button>}
          </div></> :
          <ReviewPassage source={source} threadId={item.pointer.thread_id} highlight={highlight}/>}
        {context.has_later && <small>{zh ? "后文已省略" : "Later text omitted"}</small>}
        {!editing && source.splitMarker && <small role="status">{zh ? "原选段只包含部分引用编号，请调整引文。" : "The excerpt cuts through a citation. Adjust it to include the whole number."}</small>}
        {!editing && !sourcesFailed && source.markers.some(marker => !marker.source) &&
          <small role="status">{zh ? "部分引用无法核对，可打开原消息查看。" : "Some citations are unavailable. Check the original message."}</small>}
        {!editing && sourcesFailed && <div className={styles.retrySources} role="status">
          {zh ? "暂时无法加载出处" : "Couldn’t load sources"}<button type="button" onClick={retry}>{zh ? "重试" : "Retry"}</button>
        </div>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer>
      <button type="button" onClick={cancel}>{editing ? (zh ? "取消" : "Cancel") : (zh ? "完成" : "Done")}</button>
      {context && (editing ? <button type="button" disabled={!valid || saving} onClick={() => void save()}>
        {saving ? (zh ? "正在确认…" : "Verifying…") : (zh ? "使用选段" : "Use selection")}</button> :
        <button type="button" onClick={() => setEditing(true)}>{zh ? "调整引文" : "Adjust excerpt"}</button>)}</footer>
  </dialog>;
}
