"use client";

import type { AttachmentPassageMessagePart, AttachmentPassagePointer } from "@alcuin/contracts";
import { FileText, MessageSquare, X } from "lucide-react";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { samePassage } from "../composer-draft-store";
import { useAttachmentDialog } from "./use-attachment-dialog";
import motion from "./attachment-dialog-motion.module.css";
import styles from "./attachment-preview.module.css";
import { joinPdfHanLines } from "./passage-match";
import quoteStyles from "./attachment-quote-action.module.css";
import reader from "./attachment-reader.module.css";
import chip from "./passage-followup.module.css";

export class PassageFollowupConflictError extends Error {
  readonly current: AttachmentPassagePointer;
  constructor(message: string, current: AttachmentPassagePointer) {
    super(message);
    this.current = current;
  }
}

export const PassageFollowupContext = createContext<{
  stageVerified(part: AttachmentPassageMessagePart, replacing?: AttachmentPassagePointer): boolean;
  stage(pointer: AttachmentPassagePointer, signal: AbortSignal, replacing?: AttachmentPassagePointer): Promise<boolean>;
  focusComposer(): void;
} | null>(null);

export function usePassageFollowup(pointer: AttachmentPassagePointer | null, onStaged: (focusComposer: () => void) => void, options?: { askLabel?: string; verified?: AttachmentPassageMessagePart }) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const followup = useContext(PassageFollowupContext);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState<PassageFollowupConflictError | null>(null);
  const pending = useRef<AbortController | null>(null);
  const ask = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  useLayoutEffect(() => { if (conflict) confirm.current?.focus(); }, [conflict]);
  const reset = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setFailed(false);
    setConflict(null);
  }, []);
  async function stage(replacing?: AttachmentPassagePointer) {
    if (!followup || !pointer || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setFailed(false);
    setConflict(null);
    try {
      const verified = options?.verified;
      const staged = verified
        ? samePassage(verified, pointer) && followup.stageVerified(verified, replacing)
        : await followup.stage(pointer, controller.signal, replacing);
      if (controller.signal.aborted) return;
      if (staged) onStaged(followup.focusComposer);
      else setFailed(true);
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof PassageFollowupConflictError) setConflict(error);
        else setFailed(true);
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  const action = pointer && followup && <div>
    <button ref={ask} type="button" className={styles.download} aria-disabled={busy || !!conflict}
      onClick={() => { if (!conflict) void stage(); }}>
      <MessageSquare size={15} aria-hidden="true" />{busy ? t("Loading…") : options?.askLabel ?? (zh ? "追问这段原文" : "Ask about this passage")}
    </button>
    {conflict && <>
      <p role="alert">{conflict.message}</p>
      <button type="button" ref={confirm} className={styles.download} onClick={() => { ask.current?.focus(); void stage(conflict.current); }}>{zh ? "替换草稿中的引用" : "Replace draft passage"}</button>
      <button type="button" className={styles.download} onClick={() => { setConflict(null); ask.current?.focus(); }}>{zh ? "保留原引用" : "Keep existing passage"}</button>
    </>}
    {failed && <p role="alert">{zh ? "未能添加这段原文，请重试。" : "Could not add this passage. Please try again."}</p>}
  </div>;
  return { action, busy, reset };
}

function pageLabel(reference: AttachmentPassageMessagePart, zh: boolean) {
  const { page_start: start, page_end: end } = reference;
  if (start == null) return null;
  const range = end != null && start !== end;
  const pages = range ? `${start}–${end}` : start;
  return zh ? `第 ${pages} 页` : `${range ? "Pages" : "Page"} ${pages}`;
}

export function PassageReferenceButton({ reference, compact = false, allowFollowup = false }: { reference: AttachmentPassageMessagePart; compact?: boolean; allowFollowup?: boolean }) {
  const zh = useI18n().locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const pendingFocus = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    if (!trigger && pendingFocus.current) {
      pendingFocus.current();
      pendingFocus.current = null;
    }
  }, [trigger]);
  const page = pageLabel(reference, zh);
  return <>
    <button className={compact ? quoteStyles.quoteAction : chip.reference} type="button" aria-haspopup="dialog"
      aria-label={zh ? `查看引用原文：${reference.name}` : `View referenced passage: ${reference.name}`}
      onClick={event => setTrigger(event.currentTarget)}>
      <FileText size={15} aria-hidden="true" />
      {compact ? (zh ? "查看引用原文" : "View referenced passage") : <>
        <span>{reference.name}{page && ` · ${page}`}</span>
        <small>{/\.pdf$/i.test(reference.name) ? joinPdfHanLines(reference.match) : reference.match}</small>
      </>}
    </button>
    {trigger && createPortal(<Snapshot reference={reference} allowFollowup={allowFollowup}
      onStaged={focusComposer => { pendingFocus.current = focusComposer; setTrigger(null); }} trigger={trigger} onClose={() => setTrigger(null)} />, document.body)}
  </>;
}

function Snapshot({ reference, trigger, onClose, allowFollowup, onStaged }: {
  reference: AttachmentPassageMessagePart; trigger: HTMLButtonElement; onClose(): void; allowFollowup: boolean; onStaged(focusComposer: () => void): void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const { dialog, closing, close: dismiss, closeThen } = useAttachmentDialog(trigger, onClose);
  const { attachment_id, start, end } = reference;
  const followup = usePassageFollowup(allowFollowup ? { attachment_id, start, end } : null,
    (focus) => closeThen(() => onStaged(focus)));
  function close() { followup.reset(); dismiss(); }
  const viewport = useRef<HTMLPreElement>(null);
  const mark = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const top = mark.current?.getClientRects()[0]?.top;
    if (viewport.current && top != null) viewport.current.scrollTop += top - viewport.current.getBoundingClientRect().top - viewport.current.clientHeight / 3;
  }, [reference]);
  const label = zh ? `引用原文：${reference.name}` : `Referenced passage: ${reference.name}`;
  const page = pageLabel(reference, zh);
  return <dialog ref={dialog} aria-label={label} className={`${reader.dialog} ${motion.dialog}`} data-closing={closing || undefined}
    onClickCapture={event => { if (closing) event.stopPropagation(); }}
    onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className={reader.shell}>
      <header className={reader.header}>
        <div><span><FileText size={14} aria-hidden/>{zh ? "引用原文" : "Referenced passage"}{page && ` · ${page}`}</span><h2>{reference.name}</h2></div>
        <button className={reader.icon} type="button" autoFocus aria-label={t("Close preview")} onClick={close}><X size={18}/></button>
      </header>
      <pre className={reader.excerpt} tabIndex={0} ref={viewport}>{reference.before}<mark ref={mark}>{reference.match}</mark>{reference.after}</pre>
      {followup.action && <footer className={reader.footer}>{followup.action}</footer>}
    </div>
  </dialog>;
}
