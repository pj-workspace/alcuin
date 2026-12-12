"use client";

import type { MessageReferenceContext } from "@alcuin/contracts";
import { ExternalLink, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { messageReferenceHref } from "./message-search-location";
import { sentenceSelection, sourceSelectionMap } from "./message-source-selection";
import { useTaskQuote } from "./tasks/task-quote-context";
import styles from "./message-excerpts.module.css";

// Native selection APIs do not consistently scroll readonly textareas on mobile.
// Measure the same wrapped text without touching scroll positions outside the field.
function selectVisibleRange(input: HTMLTextAreaElement, start: number, end: number) {
  input.focus({ preventScroll: true });
  input.setSelectionRange(start, end);
  if (input.scrollHeight <= input.clientHeight) return;
  const computed = getComputedStyle(input);
  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  for (const property of ["font", "font-variation-settings", "font-feature-settings", "line-height", "letter-spacing",
    "word-spacing", "direction", "text-align", "text-indent", "tab-size", "white-space", "overflow-wrap",
    "word-break", "line-break", "text-transform", "padding"]) {
    mirror.style.setProperty(property, computed.getPropertyValue(property));
  }
  Object.assign(mirror.style, { position: "fixed", top: "0", left: "0", visibility: "hidden",
    pointerEvents: "none", boxSizing: "border-box", width: input.clientWidth + "px", border: "0" });
  const text = document.createTextNode(input.value);
  mirror.append(text);
  input.after(mirror);
  try {
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const bounds = range.getBoundingClientRect();
    const top = bounds.top - mirror.getBoundingClientRect().top;
    const margin = Math.max(8, (input.clientHeight - bounds.height) / 2);
    input.scrollTop = Math.max(0, top - margin);
  } finally {
    mirror.remove();
  }
}

export function MessageSourceReader({ item, draftKey, onClose }: {
  item: DraftMessageReference; draftKey: string; onClose: (key: string) => void;
}) {
  const zh = useI18n().locale === "zh";
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const readingArea = useRef<HTMLDivElement>(null);
  const highlight = useRef<HTMLElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  const stopped = useRef(false);
  const [closing, setClosing] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [context, setContext] = useState<MessageReferenceContext | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [range, setRange] = useState([0, 0]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const key = messagePointerKey(item.pointer);
  useLayoutEffect(() => {
    const element = dialog.current!;
    stopped.current = false;
    element.showModal();
    return () => { stopped.current = true; pending.current?.abort(); element.close(); };
  }, []);
  useEffect(() => {
    const request = new AbortController();
    void alcuinApi.getMessageReferenceContext(item.pointer, request.signal).then(result => {
      if (request.signal.aborted || stopped.current) return;
      if (messagePointerKey(result.reference) !== key) throw new Error();
      setContext(result);
    }).catch(() => { if (!request.signal.aborted && !stopped.current) setFailed(true); });
    return () => request.abort();
  }, [attempt, item, key]);
  const source = useMemo(() => context && sourceSelectionMap(context.before, context.reference.excerpt, context.after), [context]);
  useLayoutEffect(() => {
    if (!source) return;
    if (editing && field.current) {
      selectVisibleRange(field.current, source.initialStart, source.initialEnd);
      setRange([source.initialStart, source.initialEnd]);
    } else if (readingArea.current && highlight.current) {
      const area = readingArea.current;
      const rect = highlight.current.getBoundingClientRect();
      const inset = Math.max(12, (area.clientHeight - rect.height) / 2);
      area.scrollTop += rect.top - area.getBoundingClientRect().top - inset;
    }
  }, [source, editing]);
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
  const ambiguous = source?.splitNewline && range[0] === source.initialStart && range[1] === source.initialEnd;
  const valid = !ambiguous && !blank && start >= 0 && length > 0 && length <= 1200;
  const selectionStatus = ambiguous ? (zh ? "原选段在换行符中间结束或开始，请重新选择范围。" : "The original selection splits a line break. Choose a new range.") :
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
    const request = new AbortController();
    pending.current = request;
    setError(""); setSaving(true);
    const base = context.reference.start - [...context.before].length;
    const pointer = { ...item.pointer, start: base + start, end: base + end };
    try {
      const part = await alcuinApi.previewMessageReference(pointer, request.signal);
      if (request.signal.aborted || stopped.current) return;
      if (messagePointerKey(part) !== messagePointerKey(pointer)) throw new Error();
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
  const speaker = snapshot?.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  return <dialog ref={dialog} aria-labelledby={titleId} className={styles.reader} data-closing={closing || committing}
    onCancel={event => { event.preventDefault(); cancel(); }}
    onClick={event => { if (event.target === dialog.current) {
      const r = dialog.current.getBoundingClientRect();
      if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) cancel();
    } }}>
    <header><div><h2 id={titleId}>{title}</h2><small>{step
        ? (zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`) + " · " + step.title
        : snapshot?.thread_title}</small>
      {snapshot && <small>{speaker} · <time dateTime={snapshot.created_at}>{new Date(snapshot.created_at).toLocaleString(zh ? "zh-CN" : "en-US")}</time></small>}</div>
      <button type="button" onClick={cancel} aria-label={zh ? "关闭" : "Close"}><X size={18}/></button></header>
    <div ref={readingArea} className={styles.readerBody}>
      {!context && (failed ? <><p role="alert">{zh ? "无法加载原文。" : "Couldn’t load the original message."}</p>
        <button type="button" onClick={() => { setFailed(false); setAttempt(value => value + 1); }}>{zh ? "重试" : "Retry"}</button></> :
        <p role="status">{zh ? "正在加载原文…" : "Loading original message…"}</p>)}
      {context && <>
        {context.has_earlier && <small>{zh ? "前文已省略" : "Earlier text omitted"}</small>}
        {editing ? <><textarea ref={field} readOnly value={source?.text ?? ""} aria-label={zh ? "选择原文" : "Select source text"}
          onSelect={event => { setRange([event.currentTarget.selectionStart, event.currentTarget.selectionEnd]); setError(""); }}/>
          <div className={styles.selectionTools}><small role="status">{selectionStatus}</small>
            {typeof Intl.Segmenter === "function" && <button type="button" disabled={saving} onClick={selectSentence}>{zh ? "选整句" : "Select sentence"}</button>}
          </div></> :
          <p className={styles.original}>{context.before}<mark ref={highlight}>{context.reference.excerpt}</mark>{context.after}</p>}
        {context.has_later && <small>{zh ? "后文已省略" : "Later text omitted"}</small>}
      </>}
      {error && <p role="alert">{error}</p>}
    </div>
    <footer>
      {context && !editing && <a className={styles.sourceLink} href={messageReferenceHref(item.pointer)} target="_blank" rel="noopener noreferrer">
        <ExternalLink size={15} aria-hidden="true"/>{zh ? "在新标签页查看原消息" : "Open original in new tab"}
      </a>}
      <button type="button" onClick={cancel}>{editing ? (zh ? "取消" : "Cancel") : (zh ? "完成" : "Done")}</button>
      {context && (editing ? <button type="button" disabled={!valid || saving} onClick={() => void save()}>
        {saving ? (zh ? "正在确认…" : "Verifying…") : (zh ? "使用选段" : "Use selection")}</button> :
        <button type="button" onClick={() => setEditing(true)}>{zh ? "调整引文" : "Adjust excerpt"}</button>)}</footer>
  </dialog>;
}
