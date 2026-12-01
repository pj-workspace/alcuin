"use client";

import type { AttachmentPassage } from "@alcuin/contracts";
import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "./use-attachment-dialog";
import { saveAttachment } from "./text-document-preview";
import motion from "./attachment-dialog-motion.module.css";
import styles from "./attachment-preview.module.css";

import { usePassageFollowup } from "./passage-followup";

type Props = { id: string; name: string; quote: string; trigger: HTMLButtonElement; onClose: () => void; onStaged: (focusComposer: () => void) => void };

export function AttachmentPassageDialog({ id, name, quote, trigger, onClose, onStaged }: Props) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const { dialog, closing, close: dismiss, closeThen } = useAttachmentDialog(trigger, onClose);
  const [occurrence, setOccurrence] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const [passage, setPassage] = useState<AttachmentPassage | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const navigationTrigger = useRef<HTMLButtonElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const lookup = useRef<AbortController | null>(null);
  const download = useRef<AbortController | null>(null);
  const excerpt = useRef<HTMLPreElement>(null);
  const match = useRef<HTMLElement>(null);
  const [downloadStatus, setDownloadStatus] = useState<"idle" | "loading" | "failed">("idle");
  useEffect(() => {
    const controller = new AbortController();
    lookup.current = controller;
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const result = await alcuinApi.findAttachmentPassage(id, quote, occurrence, controller.signal);
        if (!controller.signal.aborted) {
          setPassage(result);
          setStatus("ready");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("failed");
      }
    });
    return () => controller.abort();
  }, [id, quote, occurrence, attempt]);
  useLayoutEffect(() => () => download.current?.abort(), [id]);
  useLayoutEffect(() => {
    const viewport = excerpt.current;
    const firstLine = match.current?.getClientRects()[0];
    if (!viewport || !firstLine) return;
    const bounds = viewport.getBoundingClientRect();
    if (firstLine.top < bounds.top || firstLine.bottom > bounds.bottom) {
      viewport.scrollTop += firstLine.top - bounds.top - viewport.clientHeight / 4;
    }
  }, [passage]);
  const pointer = status === "ready" && passage?.start != null && passage.end != null
    ? { attachment_id: id, start: passage.start, end: passage.end } : null;
  const followup = usePassageFollowup(pointer, (focus) => closeThen(() => onStaged(focus)));
  function close() {
    followup.reset();
    lookup.current?.abort();
    download.current?.abort();
    dismiss();
  }
  function navigate(next: number) {
    if (followup.busy || !passage || status !== "ready" || next < 1 || next > passage.total) return;
    lookup.current?.abort();
    setStatus("loading");
    followup.reset();
    setOccurrence(next);
  }
  async function downloadOriginal() {
    if (download.current) return;
    const controller = new AbortController();
    download.current = controller;
    setDownloadStatus("loading");
    try {
      const blob = await alcuinApi.getAttachmentContent(id, controller.signal);
      if (!controller.signal.aborted) {
        saveAttachment(blob, name);
        setDownloadStatus("idle");
      }
    } catch {
      if (!controller.signal.aborted) setDownloadStatus("failed");
    } finally {
      if (download.current === controller) download.current = null;
    }
  }
  function retry() {
    (navigationTrigger.current ?? closeButton.current)?.focus({ preventScroll: true });
    setStatus("loading");
    setAttempt((value) => value + 1);
  }
  const retained = passage?.occurrence != null;
  const failure = retained
    ? (zh ? `无法加载第 ${occurrence} 处匹配，仍显示第 ${passage.occurrence} 处。` : `Could not load match ${occurrence}. Showing match ${passage.occurrence}.`)
    : (zh ? "暂时无法查找引文。" : "The attachment lookup failed.");
  const page = passage?.page_start;
  const end = passage?.page_end;
  const pages = end != null && end !== page ? `${page}–${end}` : String(page);
  const pageLabel = zh ? `第 ${pages} 页` : `${end != null && end !== page ? "Pages" : "Page"} ${pages}`;
  return <dialog ref={dialog} className={`${styles.textDialog} ${motion.dialog}`} data-closing={closing || undefined}
    aria-label={name} onCancel={(event) => { event.preventDefault(); close(); }}
    onClickCapture={(event) => { if (closing) event.stopPropagation(); }}
    onClick={(event) => { if (event.target === dialog.current) close(); }}>
    <div className={styles.panel}>
      <header><strong>{name}</strong><button ref={closeButton} type="button" autoFocus className={styles.icon} onClick={close} aria-label={t("Close preview")}><X size={18} /></button></header>
      {status === "loading" && !retained && <p role="status">{t("Loading…")}</p>}
      {passage && (passage.total === 0
        ? <><p role="status">{zh ? "在此附件中未找到匹配的引文。" : "No match was found in this attachment."}</p>
          <figure className={styles.missingQuote}>
            <figcaption>{zh ? "引用的文字" : "Quoted text"}</figcaption>
            <blockquote tabIndex={0}>{quote}</blockquote>
          </figure></>
        : <div className={styles.excerpt} aria-busy={status === "loading"}>
          {page != null && <small>{pageLabel}</small>}
          <pre ref={excerpt} tabIndex={0}>{passage.before}<mark ref={match}>{passage.match}</mark>{passage.after}</pre>
        </div>)}
      {passage && passage.total > 1 && <div className={styles.passageNav}>
        <button type="button" className={styles.icon} aria-disabled={followup.busy || status !== "ready" || occurrence <= 1}
          aria-label={zh ? "上一个匹配" : "Previous match"} onClick={(event) => { navigationTrigger.current = event.currentTarget; navigate(occurrence - 1); }}><ChevronLeft size={18} /></button>
        <span role="status">{zh ? `第 ${passage.occurrence} 处，共 ${passage.total} 处` : `${passage.occurrence} of ${passage.total}`}</span>
        <button type="button" className={styles.icon} aria-disabled={followup.busy || status !== "ready" || occurrence >= passage.total}
          aria-label={zh ? "下一个匹配" : "Next match"} onClick={(event) => { navigationTrigger.current = event.currentTarget; navigate(occurrence + 1); }}><ChevronRight size={18} /></button>
        <small role="status">{status === "loading" && (zh ? `正在加载第 ${occurrence} 处…` : `Loading match ${occurrence}…`)}</small>
      </div>}
      {status === "failed" && <div><p role="alert">{failure}</p>
        <button type="button" onClick={retry}>{zh ? "重新查找" : "Retry lookup"}</button></div>}
      {followup.action}
      <button type="button" className={styles.download} disabled={downloadStatus === "loading"} onClick={() => void downloadOriginal()}>
        <Download size={15} />{downloadStatus === "loading" ? t("Loading…") : zh ? "下载原文件" : "Download original"}
      </button>
      {downloadStatus === "failed" && <small role="alert">{t("Download failed · retry")}</small>}
    </div>
  </dialog>;
}
