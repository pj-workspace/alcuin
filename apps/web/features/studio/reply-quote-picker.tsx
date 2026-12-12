"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, Search } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import { selectVisibleRange, useQuoteField } from "./use-quote-field";
import { ReplyQuoteFind } from "./reply-quote-find";
import { useQuoteViewport } from "./use-quote-viewport";
import { sentenceSelection } from "./message-source-selection";
import type { CitationSource } from "./citations/citation-model";
import { replyPickerSource } from "./citations/portable-citations";
import { answerQuoteLabel, type AnswerQuoteTarget } from "./reply-quote-context";
import { passageLimit as replyQuoteLimit } from "./save-passage";
import styles from "./reply-quote-picker.module.css";

type Range = { start: number; end: number };
export { replyQuoteLimit };

function initialSelection(source: ReturnType<typeof replyPickerSource>, initial?: Range): Range {
  const { text, offsets } = source;
  if (initial?.start === 0 && initial.end === 0) return { start: 0, end: 0 };
  if (initial && initial.start >= 0 && initial.end > initial.start) {
    const start = offsets.indexOf(initial.start);
    const end = offsets.indexOf(initial.end);
    if (start >= 0 && end > start && text.slice(start, end).trim()) return { start, end };
    return { start: 0, end: 0 };
  }
  if (offsets[offsets.length - 1] <= replyQuoteLimit) return { start: 0, end: text.length };
  const start = Math.max(0, text.search(/\S/u));
  const lineEnd = text.indexOf("\n", start);
  let end = start;
  const stop = lineEnd < 0 ? text.length : lineEnd;
  for (let next = start + 1; next <= stop; next++) {
    if (offsets[next] < 0) continue;
    if (offsets[next] - offsets[start] > replyQuoteLimit) break;
    end = next;
  }
  return { start, end };
}

export function ReplyQuotePicker({ text, sources, initialRange, initialQuery, onCorrect, onConfirm, onAbort, onFinish, onBack, step, taskStep, fromAnswers, answer, save, replace, updatedReply }: {
  text: string; initialRange?: Range; initialQuery?: string; onConfirm(range: Range): Promise<void>; onAbort(): void; onFinish(added: boolean): void;
  sources?: CitationSource[];
  onCorrect?(range: Range): void;
  onBack?: () => void;
  step?: "original" | "revised";
  save?: boolean;
  replace?: boolean;
  updatedReply?: boolean;
  fromAnswers?: boolean;
  answer?: AnswerQuoteTarget["mode"];
  taskStep?: string;
}) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useQuoteViewport(dialog);
  const [finding, setFinding] = useState(!!initialQuery);
  const [findQuery, setFindQuery] = useState(initialQuery);
  const findInput = useRef<HTMLInputElement>(null);
  const canFind = !!initialQuery || text.length > 240;
  const submitting = useRef(false);
  const closing = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const source = useMemo(() => replyPickerSource(text, sources ?? [], zh), [text, sources, zh]);
  const rangeStart = initialRange?.start;
  const rangeEnd = initialRange?.end;
  const requireSelection = !!(step || taskStep || save || answer || replace);
  const initial = useMemo(() => {
    // Avoid preselecting a clipped prefix for a pair, task or saved passage.
    if (requireSelection && rangeStart === undefined && source.offsets[source.text.length] > replyQuoteLimit) return { start: 0, end: 0 };
    return initialSelection(source, rangeStart !== undefined && rangeEnd !== undefined
      ? { start: rangeStart, end: rangeEnd } : undefined);
  }, [source, rangeStart, rangeEnd, requireSelection]);
  const [selection, setSelection] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  // Native textarea selections disappear when the search field takes focus.
  // Keep the read-only highlight aligned while scrolling or opening the keyboard.
  useLayoutEffect(() => {
    const input = field.current;
    const layer = backdrop.current;
    if (!finding || !input || !layer) return;
    const sync = () => {
      layer.style.width = input.clientWidth + "px";
      layer.scrollTop = input.scrollTop;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(input);
    input.addEventListener("scroll", sync);
    return () => {
      observer.disconnect();
      input.removeEventListener("scroll", sync);
    };
  }, [finding]);
  useQuoteField(field, true, (start, end) => {
    if (submitting.current || closing.current || (selection.start === start && selection.end === end)) return;
    setSelection({ start, end });
    setError("");
  });
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      window.clearTimeout(closeTimer.current);
      node.close();
    };
  }, []);
  useLayoutEffect(() => {
    const input = field.current!;
    // Measure native wrapping, including long lines and CJK, at the available width.
    const fit = () => {
      const scrollTop = input.scrollTop;
      input.style.height = "0px";
      input.style.height = (input.scrollHeight + input.offsetHeight - input.clientHeight) + "px";
      input.scrollTop = scrollTop;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(dialog.current!, { box: "content-box" });
    return () => observer.disconnect();
  }, [source, field]);
  useLayoutEffect(() => {
    const input = field.current!;
    selectVisibleRange(input, initial.start, initial.end);
    setSelection({ start: initial.start, end: initial.end });
  }, [source, initial.start, initial.end, field]);
  function selectMatch(match: Range) {
    if (submitting.current || closing.current || !field.current) return;
    const next = initialSelection(source, match);
    selectVisibleRange(field.current, next.start, next.end, false);
    setSelection(next);
    setError("");
  }
  function openFind() {
    if (finding) {
      findInput.current?.focus({ preventScroll: true });
      findInput.current?.select();
    } else setFinding(true);
  }
  function closeFind() {
    setFinding(false);
    setFindQuery(undefined);
    if (field.current) selectVisibleRange(field.current, selection.start, selection.end);
  }
  function selectSentence() {
    const input = field.current;
    if (!input || submitting.current) return;
    const sentence = sentenceSelection(source.text, input.selectionStart, input.selectionEnd,
      input.selectionDirection, zh ? "zh" : "en");
    if (!Array.isArray(sentence)) {
      setError(zh ? "请先点选一句话中的文字。" : "Place the cursor within a sentence first.");
      return;
    }
    selectVisibleRange(input, ...sentence);
    setSelection({ start: sentence[0], end: sentence[1] });
    setError("");
  }
  const start = source.offsets[selection.start];
  const end = source.offsets[selection.end];
  const length = end - start;
  const valid = start >= 0 && end > start && length <= replyQuoteLimit && !!source.text.slice(selection.start, selection.end).trim();
  function close(added: boolean) {
    const node = dialog.current;
    if (!node?.open || closing.current) return;
    closing.current = true;
    if (!added) onAbort();
    node.dataset.closing = "true";
    if (!window.matchMedia("(prefers-reduced-motion: no-preference)").matches || typeof node.getAnimations !== "function") {
      onFinish(added);
      return;
    }
    // Allow both the panel and its backdrop to finish. The timer still releases
    // the modal when animation events are unavailable or interrupted.
    closeTimer.current = window.setTimeout(() => onFinish(added), 170);
  }

  async function confirm(intent: "confirm" | "correct") {
    if (!valid || submitting.current || closing.current) return;
    const input = field.current;
    if (!input) return;
    if (input.selectionStart !== selection.start || input.selectionEnd !== selection.end) {
      setSelection({ start: input.selectionStart, end: input.selectionEnd });
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      if (intent === "correct") {
        onCorrect?.({ start, end });
        return;
      }
      await onConfirm({ start, end });
      close(true);
    } catch (reason) {
      if (!closing.current && dialog.current) setError(reason instanceof Error && reason.message ? reason.message
        : replace ? (zh ? "替换引用失败，请重试。" : "Could not replace the quote. Try again.")
        : save ? (zh ? "收藏失败，请重试。" : "Couldn’t save the passage. Try again.")
        : zh ? "添加引用失败，请重试。" : "Could not add the quote. Try again.");
    } finally {
      submitting.current = false;
      if (!closing.current && dialog.current) setBusy(false);
    }
  }
  const nested = replace || updatedReply;
  const title = updatedReply ? (zh ? "引用新回答" : "Quote new reply")
    : replace ? (zh ? "选择新引用" : "Select new quote")
    : save ? (zh ? "收藏片段" : "Save passage")
    : fromAnswers && step === "original" ? (zh ? "选取较早的回复 · 1/2" : "Select from the earlier reply · 1/2")
    : fromAnswers && step === "revised" ? (zh ? "选取较新的回复 · 2/2" : "Select from the later reply · 2/2")
    : step === "original" ? (zh ? "选取原回答片段 · 1/2" : "Select from the original reply · 1/2")
    : step === "revised" ? (zh ? "选取新回答片段 · 2/2" : "Select from the new reply · 2/2")
    : answer ? (zh ? "选择回答的依据" : "Choose a passage for your answer")
    : zh ? "引用回复片段" : "Quote a reply";
  const action = replace ? answerQuoteLabel("replace", zh) : save ? title : step === "original" ? (zh ? "下一步" : "Next")
    : step === "revised" ? (zh ? "引用这两段" : "Quote both")
    : answer ? answerQuoteLabel(answer, zh) : zh ? "添加引用" : "Add quote";
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={id}
    onKeyDown={event => {
      if (nested) event.stopPropagation();
      if (event.nativeEvent.isComposing || busy || closing.current) return;
      if (canFind && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        event.stopPropagation();
        openFind();
      }
    }}
    onClickCapture={event => { if (closing.current) event.stopPropagation(); }}
    onClose={event => { if (nested) event.stopPropagation(); }}
    onClick={event => { if (nested) event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); if (nested) event.stopPropagation(); close(false); }}>
    <div className={styles.heading}>
      {onBack && <button type="button" disabled={busy} aria-label={zh ? "返回上文列表" : "Back to earlier replies"} onClick={onBack}>
        <ChevronLeft size={19} aria-hidden />
      </button>}
      <h2 id={id}>{title}</h2>
      {canFind && !finding && <button className={styles.openFind} type="button" disabled={busy}
        aria-label={zh ? "查找回复内容" : "Find in reply"} aria-keyshortcuts="Control+f Meta+f" onClick={openFind}>
        <Search size={18} aria-hidden />
      </button>}
    </div>
    {taskStep && <p className={styles.step}>{taskStep}</p>}
    {finding && <ReplyQuoteFind text={text} input={findInput} zh={zh} initialQuery={findQuery}
      start={start} end={end} disabled={busy} selectMatch={selectMatch} close={closeFind} />}
    <p className={finding ? styles.findHint : undefined} id={id + "-help"}>{save && (zh ? "片段将收藏在当前工作区。" : "Saved passages stay in this workspace. ")}
      {updatedReply && initial.end > initial.start ? (zh ? "已选中新内容，可调整后加入草稿。" : "Adjust the selection if needed, then add it to your draft.")
        : replace && initial.end > initial.start ? (zh ? "已选中对应的新内容，可以调整选区后再替换。" : "The updated passage is selected. Adjust it before replacing the quote if needed.") : <>
      <span className={styles.keyboardHint}>{zh ? "拖选文字，或用 Shift + 方向键调整选区。"
        : "Drag to select. Adjust with Shift + arrow keys."}</span>
      <span className={styles.touchHint}>{zh ? "长按选取文字，或轻点一句后选中当前句。"
        : "Touch and hold to select, or tap a sentence and choose Select sentence."}</span></>}</p>
    <div className={styles.source}>
      <textarea ref={field} value={source.text} disabled={busy} rows={1} readOnly spellCheck={false} aria-label={zh ? "回复原文" : "Reply source"}
        aria-describedby={id + "-help"} />
      {finding && <div ref={backdrop} className={styles.highlight} aria-hidden="true">
        {source.text.slice(0, selection.start)}<mark>{source.text.slice(selection.start, selection.end)}</mark>{source.text.slice(selection.end)}
      </div>}
    </div>
    <div className={styles.selectionTools}>
    <button type="button" disabled={busy} onClick={selectSentence}>{zh ? "选中当前句" : "Select sentence"}</button>
    <p role="status" data-invalid={!valid && !(requireSelection && !length)}>{requireSelection && !length
      ? (zh ? "请选择一段，最多 1,200 字" : "Select up to 1,200 characters")
      : rangeStart === 0 && rangeEnd === 0 && length === 0
      ? (zh ? "请在原文中重新选择要引用的文字。" : "Select the text to quote again in the reply source.")
      : start < 0 || end < 0 ? (zh ? "请完整选取字符或引用编号。" : "Select whole characters or citation numbers.")
      : length > replyQuoteLimit ? (zh ? `已选 ${length} 字，请缩短至 1200 字以内。` : `${length} characters selected. Shorten the selection to 1,200.`)
      : zh ? `已选 ${length} / 1200 字` : `${length} / 1,200 characters selected`}</p>
    </div>
    {error && <p role="alert">{error}</p>}
    <footer className={onCorrect ? styles.withCorrection : undefined}>
      <button type="button" onClick={() => close(false)}>{zh ? "取消" : "Cancel"}</button>
      {onCorrect && <button type="button" aria-haspopup="dialog" disabled={!valid || busy} onClick={() => confirm("correct")}>
        {zh ? "更正这段" : "Correct passage"}
      </button>}
      <button type="button" disabled={!valid || busy} onClick={() => confirm("confirm")}>
        {busy && replace ? (zh ? "正在替换…" : "Replacing…")
          : busy && save ? (zh ? "正在收藏…" : "Saving…")
          : busy && step !== "original" ? (zh ? "正在添加…" : "Adding…") : action}
      </button>
    </footer>
  </dialog>;
}
