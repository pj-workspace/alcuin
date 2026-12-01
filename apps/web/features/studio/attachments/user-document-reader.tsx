"use client";

import type { AttachmentPassageMessagePart, AttachmentSourcePage } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ArrowLeft, ArrowRight, Check, Download, FileText, MessageSquare, RotateCcw, X } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { PassageFollowupContext, usePassageFollowup } from "./passage-followup";
import { passageSelection } from "./reader-selection";
import { useAttachmentDialog } from "./use-attachment-dialog";
import motion from "./attachment-dialog-motion.module.css";
import styles from "./attachment-reader.module.css";

export function UserDocumentReader({ threadId, id, name, trigger, onClose, onDownload, downloading, downloadFailed }: {
  threadId: string; id: string; name: string; trigger: HTMLButtonElement; onClose(): void;
  onDownload(): void; downloading: boolean; downloadFailed: boolean;
}) {
  const zh = useI18n().locale === "zh";
  const canAsk = Boolean(useContext(PassageFollowupContext));
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  const title = useId();
  const group = useId();
  const textRoot = useRef<HTMLDivElement>(null);
  const readingArea = useRef<HTMLDivElement>(null);
  const restoreReadingFocus = useRef(false);
  const [offsets, setOffsets] = useState([0]);
  const offset = offsets.at(-1)!;
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<AttachmentSourcePage | null>(null);
  const [loadError, setLoadError] = useState<"unavailable" | "extraction" | "temporary" | null>(null);
  const [selection, setSelection] = useState<{ start: number; end: number; precise?: boolean } | null>(null);
  const [verified, setVerified] = useState<AttachmentPassageMessagePart | null>(null);
  const [selectionFailed, setSelectionFailed] = useState(false);
  const [verificationAttempt, setVerificationAttempt] = useState(0);
  const askLabel = zh ? "就这段追问" : "Ask about this excerpt";
  const pointer = selection && { attachment_id: id, start: selection.start, end: selection.end };
  const followup = usePassageFollowup(verified && pointer, focusComposer => {
    const resume = () => { flushSync(onClose); focusComposer(); };
    if (window.matchMedia("(pointer: coarse)").matches) resume();
    else closeThen(resume);
  }, { askLabel, verified: verified ?? undefined });

  useEffect(() => {
    const request = new AbortController();
    alcuinApi.readAttachmentSource(threadId, id, offset, request.signal).then(result => {
      if (!request.signal.aborted) setPage(result);
    }).catch(error => {
      if (request.signal.aborted) return;
      const status = error instanceof AlcuinApiError ? error.status : 0;
      if (status === 403 || status === 404) setLoadError("unavailable");
      else if (status === 422) setLoadError("extraction");
      else setLoadError("temporary");
    });
    return () => request.abort();
  }, [threadId, id, offset, attempt]);

  useEffect(() => {
    if (!selection || !canAsk) return;
    const request = new AbortController();
    function verify(start: number, end: number) {
      alcuinApi.previewAttachmentPassage(threadId, { attachment_id: id, start, end }, request.signal).then(result => {
        if (!request.signal.aborted) {
          if (result.attachment_id === id && result.start === start && result.end === end) setVerified(result);
          else setSelectionFailed(true);
        }
      }).catch(() => { if (!request.signal.aborted) setSelectionFailed(true); });
    }
    // Wait for native selection handles to settle before requesting the exact range.
    const timer = selection.precise ? window.setTimeout(() => verify(selection.start, selection.end), 150) : undefined;
    if (!selection.precise) verify(selection.start, selection.end);
    return () => { window.clearTimeout(timer); request.abort(); };
  }, [threadId, id, selection, canAsk, verificationAttempt]);

  useLayoutEffect(() => {
    if (!page || !restoreReadingFocus.current) return;
    restoreReadingFocus.current = false;
    if (readingArea.current) {
      readingArea.current.scrollTop = 0;
      readingArea.current.focus({ preventScroll: true });
    }
  }, [page]);

  const { reset } = followup;
  const select = useCallback((value: typeof selection) => {
    reset();
    setVerified(null);
    setSelectionFailed(false);
    setSelection(value);
  }, [reset]);

  function nativeRange() {
    const active = window.getSelection();
    return active?.rangeCount === 1 && !active.isCollapsed && textRoot.current
      ? passageSelection(active.getRangeAt(0), textRoot.current) : null;
  }
  useEffect(() => {
    if (!canAsk || !page || closing || followup.busy) return;
    function selectedText() {
      const value = nativeRange();
      if (value && (value.start !== selection?.start || value.end !== selection?.end)) select({ ...value, precise: true });
    }
    document.addEventListener("selectionchange", selectedText);
    return () => document.removeEventListener("selectionchange", selectedText);
  }, [canAsk, page, closing, followup.busy, selection, select]);

  function turnPage(next: number[]) {
    select(null);
    setLoadError(null);
    setPage(null);
    restoreReadingFocus.current = true;
    setOffsets(next);
  }

  // Each input corresponds to the exact range in the stored extraction, including astral characters.
  const paragraphs: { text: string; start: number; end: number }[] = [];
  if (page) {
    let start = page.start;
    for (const token of page.text.split(/(\r\n|[\n\r])/u)) {
      const end = start + [...token].length;
      if (token.trim()) paragraphs.push({ text: token, start, end });
      start = end;
    }
  }
  const selectable = canAsk && paragraphs.length > 0;
  const paginated = offsets.length > 1 || Boolean(page && page.end < page.total);
  const downloadLabel = zh ? `下载 ${name}` : `Download ${name}`;
  return <dialog ref={dialog} aria-labelledby={title} className={`${styles.dialog} ${motion.dialog}`} data-closing={closing || undefined}
    onClickCapture={event => { if (closing) { event.preventDefault(); event.stopPropagation(); } }}
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className={styles.shell}>
      <header className={styles.header}>
        <div><span><FileText size={14} aria-hidden/>{zh ? "附件原文" : "Attachment text"}</span><h2 id={title}>{name}</h2></div>
        <button type="button" autoFocus className={styles.icon} aria-label={zh ? "关闭预览" : "Close preview"} onClick={close}><X size={19}/></button>
      </header>
      <div className={styles.body} ref={readingArea} tabIndex={-1}>
        {!page && (loadError
          ? <div className={styles.status}><p role="alert">{loadError === "unavailable" ? (zh ? "当前对话无法访问这份文件。" : "This file is unavailable in this conversation.")
            : loadError === "extraction" ? (zh ? "无法显示这份文件的提取文字，可下载原文件查看。" : "The extracted text is unavailable. Download the original to read it.")
            : (zh ? "暂时无法读取原文。" : "The document text could not be loaded.")}</p>
            {loadError === "temporary" && <button type="button" onClick={() => { setLoadError(null); setAttempt(n => n + 1); }}><RotateCcw size={14}/>{zh ? "重试" : "Retry"}</button>}
            {loadError !== "unavailable" && <button type="button" onClick={onDownload} disabled={downloading} aria-label={downloadLabel}><Download size={14}/>{zh ? "下载原文件" : "Download original"}</button>}</div>
          : <p role="status" className={styles.hint}>{zh ? "正在读取原文…" : "Loading document…"}</p>)}
        {downloadFailed && <p role="alert">{zh ? "下载失败，请重试。" : "Download failed. Try again."}</p>}
        {page && <>
          {canAsk && paragraphs.length > 0 && <p id={group + "-hint"} className={styles.hint}>{zh ? "点选一段，或划选想问的文字。" : "Choose a passage or highlight the words you want to ask about."}</p>}
          <div ref={textRoot} className={styles.text} role={canAsk ? "radiogroup" : undefined} aria-describedby={canAsk && paragraphs.length ? group + "-hint" : undefined} aria-label={canAsk ? (zh ? "选择原文段落" : "Choose a passage") : undefined}>
            {paragraphs.map(part => canAsk ? <label className={styles.paragraph} key={part.start}
              data-heading={/\.(?:md|markdown)$/i.test(name) && /^#{1,6}\s/u.test(part.text) || undefined}
              data-selected-text={selection?.precise && selection.start < part.end && selection.end > part.start || undefined}
              onClick={event => { if (nativeRange() && !(event.target instanceof HTMLInputElement)) event.preventDefault(); }}>
              <input type="radio" name={group} checked={selection?.start === part.start && selection.end === part.end} disabled={followup.busy || closing} onChange={() => select({ start: part.start, end: part.end })}/>
              <span data-source-text="" data-source-start={part.start}>{part.text}</span><Check size={15} className={styles.check} aria-hidden/>
            </label> : <p key={part.start}>{part.text}</p>)}
            {!paragraphs.length && <p className={styles.hint}>{zh ? "这一部分没有可选文字。" : "No selectable text in this section."}</p>}
          </div>
        </>}
      </div>
      {(selectable || paginated) && <footer className={styles.footer}>
        {paginated && <nav className={styles.pager} aria-label={zh ? "浏览原文" : "Browse document"}>
          <button type="button" className={styles.icon} disabled={offsets.length < 2 || followup.busy} aria-label={zh ? "上一部分" : "Previous section"} onClick={() => turnPage(offsets.slice(0, -1))}><ArrowLeft size={16}/></button>
          <span>{zh ? `第 ${offsets.length} 部分` : `Section ${offsets.length}`}</span>
          <button type="button" className={styles.icon} disabled={!page || page.end >= page.total || followup.busy} aria-label={zh ? "下一部分" : "Next section"} onClick={() => { if (page) turnPage([...offsets, page.end]); }}><ArrowRight size={16}/></button>
        </nav>}
        {canAsk && selection?.precise && verified && <small className={styles.selectedText} role="status">{zh ? "所选文字" : "Selected text"} · {verified.match}</small>}
        {selectable && (selectionFailed
          ? <div className={styles.retry}><small role="alert">{zh ? "未能核对摘录" : "Could not verify the passage"}</small><button type="button" onClick={() => { setSelectionFailed(false); setVerificationAttempt(n => n + 1); }}><RotateCcw size={14}/>{zh ? "重试" : "Retry"}</button></div>
          : followup.action ?? <button type="button" disabled className={styles.ask}><MessageSquare size={15} aria-hidden/>{selection ? (zh ? "正在核对摘录…" : "Checking passage…") : askLabel}</button>)}
      </footer>}
    </div>
  </dialog>;
}
