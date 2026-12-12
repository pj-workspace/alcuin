"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import Link from "next/link";
import { ChevronRight, ListChecks, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { AskAboutQuote } from "./ask-about-quote";
import { composerDrafts, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { messageReferenceHref, type MessageReturnLocation } from "./message-search-location";
import { replyExcerptPreview } from "./citations/portable-citations";
import { QuotedPassage } from "./citations/quoted-passage";
import { MessageSourceReader } from "./message-source-reader";
import { useTaskQuote } from "./tasks/task-quote-context";
import styles from "./message-excerpts.module.css";

export function MessageExcerpt({ part, returnTo, draftAction, pairedRevision, canRequote }: {
  pairedRevision?: string; draftAction?: ReactNode; part: MessageReferencePart; returnTo?: MessageReturnLocation; canRequote?: boolean;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [expanded, setExpanded] = useState(false);
  const step = useTaskQuote(pairedRevision ? null : part);
  const origin = step?.origin;
  const preview = useMemo(() => part.role === "assistant" ? replyExcerptPreview(part.excerpt) : part.excerpt, [part.role, part.excerpt]);
  const speaker = pairedRevision === part.run_id ? (zh ? "新回答" : "New reply")
    : pairedRevision ? (zh ? "原回答" : "Original reply")
    : part.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  const date = new Date(part.created_at);
  const language = zh ? "zh-CN" : "en-US";
  const today = date.toDateString() === new Date().toDateString();
  const shortTime = new Intl.DateTimeFormat(language, today ? { hour: "numeric", minute: "2-digit" } :
    { month: "short", day: "numeric" }).format(date);
  return <details className={styles.excerpt} onToggle={event => setExpanded(event.currentTarget.open)}
    data-reply={pairedRevision ? (pairedRevision === part.run_id ? "new" : "original") : undefined}>
    <summary>
      <ChevronRight className={styles.chevron} size={15} aria-hidden="true"/>
      {origin ? <strong className={styles.step} title={origin.title}>
        <span>{zh ? `第 ${origin.ordinal + 1} 步` : `Step ${origin.ordinal + 1}`}</span>
        <span>{origin.title}</span>
      </strong> : <strong title={part.thread_title}>{pairedRevision ? speaker : part.thread_title}</strong>}
      <small>{!pairedRevision && !origin && speaker + " · "}<time dateTime={part.created_at} title={date.toLocaleString(language)}>{shortTime}</time></small>
      <span className={styles.preview}>{preview}</span>
    </summary>
    {expanded ? <QuotedPassage active pointer={part} text={part.excerpt}/> : <blockquote>{part.excerpt}</blockquote>}
    <div className={styles.actions}>
      {expanded && canRequote && <AskAboutQuote part={part} />}
      {step && <button type="button" className={styles.viewStep} aria-controls="studio-canvas-panel"
        onClick={event => step.view(event.currentTarget)}>
        <ListChecks size={15} aria-hidden />{zh ? "查看这一步" : "View step"}
      </button>}
      {draftAction ?? <Link scroll={false} href={messageReferenceHref(part, returnTo)}>{zh ? "查看原消息" : "Open original message"}</Link>}
    </div>
  </details>;
}

function DraftExcerpt({ item, draftKey, disabled, onReview, pairedRevision }: {pairedRevision?: string; onReview: () => void; item: DraftMessageReference; draftKey: string; disabled: boolean}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  useEffect(() => {
    if (item.snapshot || item.failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(() => {
      if (signal.aborted) return;
      void alcuinApi.previewMessageReference(item.pointer, signal).then(part => {
        if (!signal.aborted) composerDrafts.resolveMessage(draftKey, item, part);
      }).catch(() => {
        if (!signal.aborted) composerDrafts.resolveMessage(draftKey, item, null);
      });
    });
    return () => controller.abort();
  }, [item, draftKey]);
  return <div className={styles.draft}>
    {item.snapshot ? <MessageExcerpt part={item.snapshot} pairedRevision={pairedRevision} draftAction={<button className={styles.review} type="button" data-review-key={messagePointerKey(item.pointer)} disabled={disabled} onClick={onReview}>{zh ? "核对原文" : "Review original"}</button>}/> : <span role="status">{item.failed ?
      (zh ? "无法加载消息片段" : "Excerpt unavailable") : (zh ? "正在加载消息片段…" : "Loading excerpt…")}</span>}
    {item.failed && <button type="button" disabled={disabled} onClick={() => composerDrafts.retryMessage(draftKey, item)}>{zh ? "重试" : "Retry"}</button>}
    <button type="button" className={styles.remove} disabled={disabled} aria-label={zh ? "移除片段" : "Remove excerpt"}
      title={zh ? "移除片段" : "Remove excerpt"} onClick={() => composerDrafts.removeMessages(draftKey, [item])}><X size={15} aria-hidden="true"/></button>
  </div>;
}

export function DraftExcerpts({ items, draftKey, disabled, pairedRevision }: { pairedRevision?: string; items: DraftMessageReference[]; draftKey: string; disabled: boolean }) {
  const { locale } = useI18n();
  const tray = useRef<HTMLElement>(null);
  const [review, setReview] = useState<{ key: string; item: DraftMessageReference } | null>(null);
  const active = review && review.key === draftKey && items.includes(review.item) && !disabled;
  useEffect(() => {
    if (review && !active) setReview(null);
  }, [review, active]);
  const closeReader = useCallback((focusKey: string) => {
    setReview(null);
    requestAnimationFrame(() => {
      if (tray.current?.dataset.draftKey !== draftKey) return;
      const target = Array.from(tray.current?.querySelectorAll<HTMLButtonElement>("[data-review-key]") ?? [])
        .find(button => button.dataset.reviewKey === focusKey);
      const details = target?.closest("details");
      if (details) details.open = true;
      target?.focus({ preventScroll: true });
    });
  }, [draftKey]);
  return <section ref={tray} data-draft-key={draftKey} className={styles.tray} aria-label={locale === "zh" ? "所选消息片段" : "Selected message excerpts"}>
    {items.map(item => <DraftExcerpt key={item.rowId} item={item} pairedRevision={pairedRevision} draftKey={draftKey} disabled={disabled} onReview={() => setReview({ key: draftKey, item })} />)}
    {active && <MessageSourceReader key={messagePointerKey(review.item.pointer)} item={review.item} draftKey={draftKey} onClose={closeReader}/>}
  </section>;
}
