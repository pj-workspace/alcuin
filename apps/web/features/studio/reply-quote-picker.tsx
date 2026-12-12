"use client";

import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { sentenceSelection } from "./message-source-selection";
import type { CitationSource } from "./citations/citation-model";
import { replyPickerSource } from "./citations/portable-citations";
import styles from "./reply-quote-picker.module.css";

type Range = { start: number; end: number };
export const replyQuoteLimit = 1200;

function initialSelection(source: ReturnType<typeof replyPickerSource>, initial?: Range): Range {
  const { text, offsets } = source;
  if (initial?.start === 0 && initial.end === 0) return { start: 0, end: 0 };
  if (initial && initial.start >= 0 && initial.end > initial.start && initial.end - initial.start <= replyQuoteLimit) {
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

// Native readonly textareas can keep scrollTop at zero after setSelectionRange.
function revealInitialSelection(input: HTMLTextAreaElement, start: number, end: number) {
  if (!start || input.scrollHeight <= input.clientHeight) return;
  const mirror = document.createElement("div");
  const computed = getComputedStyle(input);
  for (const property of ["font", "font-variation-settings", "font-feature-settings", "line-height",
    "letter-spacing", "word-spacing", "direction", "text-align", "text-indent", "tab-size",
    "white-space", "overflow-wrap", "word-break", "line-break", "text-transform", "padding"]) {
    mirror.style.setProperty(property, computed.getPropertyValue(property));
  }
  Object.assign(mirror.style, { position: "fixed", visibility: "hidden", pointerEvents: "none",
    boxSizing: "border-box", width: input.clientWidth + "px", top: "0", left: "0" });
  mirror.setAttribute("aria-hidden", "true");
  const text = document.createTextNode(input.value);
  mirror.append(text);
  input.after(mirror);
  try {
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, end);
    const bounds = range.getBoundingClientRect();
    input.scrollTop = bounds.top - mirror.getBoundingClientRect().top - Math.max(8, (input.clientHeight - bounds.height) / 2);
  } finally {
    mirror.remove();
  }
}

export function ReplyQuotePicker({ text, sources, initialRange, onConfirm, onAbort, onFinish, step, taskStep }: {
  text: string; initialRange?: Range; onConfirm(range: Range): Promise<void>; onAbort(): void; onFinish(added: boolean): void;
  sources?: CitationSource[];
  step?: "original" | "revised";
  taskStep?: string;
}) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const closing = useRef(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const source = useMemo(() => replyPickerSource(text, sources ?? [], zh), [text, sources, zh]);
  const rangeStart = initialRange?.start;
  const rangeEnd = initialRange?.end;
  const initial = useMemo(() => {
    // Pair selection never pre-accepts a clipped prefix of a long reply.
    if ((step || (taskStep && rangeStart === undefined)) && source.offsets[source.text.length] > replyQuoteLimit) return { start: 0, end: 0 };
    return initialSelection(source, rangeStart !== undefined && rangeEnd !== undefined
      ? { start: rangeStart, end: rangeEnd } : undefined);
  }, [source, rangeStart, rangeEnd, step, taskStep]);
  const [selection, setSelection] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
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
    observer.observe(input.parentElement!, { box: "content-box" });
    return () => observer.disconnect();
  }, [source]);
  useLayoutEffect(() => {
    const input = field.current!;
    input.focus({ preventScroll: true });
    input.setSelectionRange(initial.start, initial.end);
    revealInitialSelection(input, initial.start, initial.end);
    setSelection({ start: initial.start, end: initial.end });
  }, [source, initial.start, initial.end]);
  function selectSentence() {
    const input = field.current;
    if (!input || submitting.current) return;
    const sentence = sentenceSelection(source.text, input.selectionStart, input.selectionEnd,
      input.selectionDirection, zh ? "zh" : "en");
    if (!Array.isArray(sentence)) {
      setError(zh ? "请先点选一句话中的文字。" : "Place the cursor within a sentence first.");
      return;
    }
    input.focus({ preventScroll: true });
    input.setSelectionRange(...sentence);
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

  async function confirm() {
    if (!valid || submitting.current || closing.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm({ start, end });
      close(true);
    } catch (reason) {
      if (!closing.current && dialog.current) setError(reason instanceof Error && reason.message ? reason.message : zh ? "添加引用失败，请重试。" : "Could not add the quote. Try again.");
    } finally {
      submitting.current = false;
      if (!closing.current && dialog.current) setBusy(false);
    }
  }
  const title = step === "original" ? (zh ? "选取原回答片段 · 1/2" : "Select from the original reply · 1/2")
    : step === "revised" ? (zh ? "选取新回答片段 · 2/2" : "Select from the new reply · 2/2")
    : zh ? "引用回复片段" : "Quote a reply";
  const action = step === "original" ? (zh ? "下一步" : "Next")
    : step === "revised" ? (zh ? "引用这两段" : "Quote both")
    : zh ? "添加引用" : "Add quote";
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={id}
    onClickCapture={event => { if (closing.current) event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); close(false); }}>
    <h2 id={id}>{title}</h2>
    {taskStep && <p className={styles.step}>{taskStep}</p>}
    <p id={id + "-help"}>{zh ? "拖选或长按选取文字，也可用 Shift + 方向键调整。"
      : "Drag or touch and hold to select. Adjust with Shift + arrow keys."}</p>
    <textarea ref={field} value={source.text} disabled={busy} rows={1} readOnly spellCheck={false} aria-label={zh ? "回复原文" : "Reply source"}
      aria-describedby={id + "-help"} onSelect={event => {
        if (submitting.current) return;
        const { selectionStart, selectionEnd } = event.currentTarget;
        setSelection({ start: selectionStart, end: selectionEnd });
        setError("");
      }} />
    <div className={styles.selectionTools}>
    <button type="button" disabled={busy} onClick={selectSentence}>{zh ? "选中当前句" : "Select sentence"}</button>
    <p role="status" data-invalid={!valid && !((step || taskStep) && !length)}>{(step || taskStep) && !length
      ? (zh ? "请选择一段，最多 1,200 字" : "Select up to 1,200 characters")
      : rangeStart === 0 && rangeEnd === 0 && length === 0
      ? (zh ? "请在原文中重新选择要引用的文字。" : "Select the text to quote again in the reply source.")
      : start < 0 || end < 0 ? (zh ? "请完整选取字符或引用编号。" : "Select whole characters or citation numbers.")
      : length > replyQuoteLimit ? (zh ? `已选 ${length} 字，请缩短至 1200 字以内。` : `${length} characters selected. Shorten the quote to 1,200.`)
      : zh ? `已选 ${length} / 1200 字` : `${length} / 1,200 characters selected`}</p>
    </div>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" onClick={() => close(false)}>{zh ? "取消" : "Cancel"}</button>
      <button type="button" disabled={!valid || busy} onClick={confirm}>{busy && step !== "original" ? (zh ? "正在添加…" : "Adding…") : action}</button>
    </footer>
  </dialog>;
}
