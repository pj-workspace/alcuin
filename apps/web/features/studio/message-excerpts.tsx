"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import Link from "next/link";
import { ChevronRight, ListChecks, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DraftExcerptStatus } from "./draft-excerpt-status";
import { useI18n } from "@/shared/lib/i18n";
import { AskAboutQuote } from "./ask-about-quote";
import { composerDrafts, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { messageReferenceHref, type MessageReturnLocation } from "./message-search-location";
import { replyExcerptPreview } from "./citations/portable-citations";
import { QuotedPassage } from "./citations/quoted-passage";
import { MessageSourceReader } from "./message-source-reader";
import { useTaskQuote } from "./tasks/task-quote-context";
import { useReplyPairLabels } from "./questions/answer-history-context";
import { correctionPassage } from "./reply-correction-preview";
import { CorrectionHistory } from "./correction-history";
import type { ConversationTurn } from "./thread-session-reducer";
import { replyChangeSpans } from "./reply-change-spans";
import styles from "./message-excerpts.module.css";

// In a narrow tray a shared prefix can hide the only difference. Keep that
// difference in view without modifying either stored excerpt.
export function usePairedPreviews(pairedRevision?: string, first?: MessageReferencePart | null, second?: MessageReferencePart | null) {
  return useMemo(() => {
    if (!pairedRevision || !first || !second) return;
    const reversed = first.run_id === pairedRevision;
    const left = replyExcerptPreview(reversed ? second.excerpt : first.excerpt).replace(/\s+/gu, " ");
    const right = replyExcerptPreview(reversed ? first.excerpt : second.excerpt).replace(/\s+/gu, " ");
    const changes = replyChangeSpans(left, right);
    function preview(text: string, side: "before" | "after") {
      const [range, ...remaining] = changes.map(item => item[side]).filter(item => item.start < item.end);
      if (!range) return text;
      const suffix: ReactNode[] = [];
      let end = range.end;
      for (const next of remaining) {
        suffix.push(text.slice(end, next.start), <mark key={next.start}>{text.slice(next.start, next.end)}</mark>);
        end = next.end;
      }
      return <span className={styles.contrast}>
        <span><bdi>{text.slice(0, range.start)}</bdi></span>
        <mark>{text.slice(range.start, range.end)}</mark>
        <span>{suffix}{text.slice(end)}</span>
      </span>;
    }
    const result = [preview(left, "before"), preview(right, "after")];
    return reversed ? result.reverse() : result;
  }, [pairedRevision, first, second]);
}

export function MessageExcerpt({ part, returnTo, draftAction, pairedRevision, canRequote, pairedPreview, correction }: {
  correction?: ConversationTurn;
  pairedPreview?: ReactNode;
  pairedRevision?: string; draftAction?: ReactNode; part: MessageReferencePart; returnTo?: MessageReturnLocation; canRequote?: boolean;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [expanded, setExpanded] = useState(false);
  const step = useTaskQuote(pairedRevision || correction ? null : part);
  const origin = step?.origin;
  const preview = useMemo(() => {
    if (pairedPreview != null) return pairedPreview;
    if (correction && correction.runId === part.run_id) {
      const passage = correctionPassage(correction, part, zh, true);
      if (passage) return <>{passage.before}<mark>{passage.excerpt}</mark>{passage.after}</>;
    }
    return part.role === "assistant" ? replyExcerptPreview(part.excerpt) : part.excerpt;
  }, [correction, part, pairedPreview, zh]);
  const labels = useReplyPairLabels(pairedRevision, zh);
  const speaker = labels ? labels[pairedRevision === part.run_id ? 1 : 0]
    : part.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  const date = new Date(part.created_at);
  const language = zh ? "zh-CN" : "en-US";
  const today = date.toDateString() === new Date().toDateString();
  const shortTime = new Intl.DateTimeFormat(language, today ? { hour: "numeric", minute: "2-digit" } :
    { month: "short", day: "numeric" }).format(date);
  const actions = <div className={styles.actions}>
    {expanded && canRequote && returnTo && part.role === "assistant" && !pairedRevision && !correction && !step &&
      <CorrectionHistory sent={{ part, destination: returnTo.threadId }} />}
    {expanded && canRequote && <AskAboutQuote part={part} />}
    {step && <button type="button" className={styles.viewStep} aria-controls="studio-canvas-panel"
      onClick={event => step.view(event.currentTarget)}>
      <ListChecks size={15} aria-hidden />{zh ? "查看这一步" : "View step"}
    </button>}
    {draftAction ?? <Link scroll={false} href={messageReferenceHref(part, returnTo)}>{zh ? "查看原消息" : "Open original message"}</Link>}
  </div>;
  return <details className={styles.excerpt} data-reply-correction={correction ? "" : undefined} onToggle={event => setExpanded(event.currentTarget.open)}
    data-reply={pairedRevision ? (pairedRevision === part.run_id ? "new" : "original") : undefined}>
    <summary>
      <ChevronRight className={styles.chevron} size={15} aria-hidden="true"/>
      {origin ? <strong className={styles.step} title={origin.title}>
        <span>{zh ? `第 ${origin.ordinal + 1} 步` : `Step ${origin.ordinal + 1}`}</span>
        <span>{origin.title}</span>
      </strong> : correction ? <strong>{zh ? "更正这段回复" : "Correcting this passage"}</strong>
        : <strong title={part.thread_title}>{pairedRevision ? speaker : part.thread_title}</strong>}
      <small>{!pairedRevision && !origin && !correction && speaker + " · "}<time dateTime={part.created_at} title={date.toLocaleString(language)}>{shortTime}</time></small>
      <span className={styles.preview}>{preview}</span>
    </summary>
    {draftAction && actions}
    {expanded ? <QuotedPassage active pointer={part} text={part.excerpt}/> : <blockquote>{part.excerpt}</blockquote>}
    {!draftAction && actions}
  </details>;
}

function DraftExcerpt({ item, draftKey, disabled, onReview, onReplaced, pairedRevision, pairedPreview, position }: {
  onReplaced: (key: string) => void;
  position: number; pairedRevision?: string; pairedPreview?: ReactNode; onReview: () => void;
  item: DraftMessageReference; draftKey: string; disabled: boolean;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  return <div className={styles.draft}>
    {item.snapshot ? <MessageExcerpt part={item.snapshot} pairedRevision={pairedRevision} pairedPreview={pairedPreview}
      draftAction={<button className={styles.review} type="button" data-review-key={messagePointerKey(item.pointer)} disabled={disabled} onClick={onReview}>{zh ? "核对原文" : "Review original"}</button>}/> :
      <DraftExcerptStatus item={item} draftKey={draftKey} disabled={disabled} position={position}/>}
    <button type="button" className={styles.remove} disabled={disabled} aria-label={zh ? `移除片段 ${position}` : `Remove excerpt ${position}`}
      title={zh ? "移除片段" : "Remove excerpt"} onClick={() => composerDrafts.removeMessages(draftKey, [item])}><X size={15} aria-hidden="true"/></button>
    {!disabled && item.snapshot?.role === "assistant" && <CorrectionHistory draft={{ draftKey, item, onReplaced }} />}
  </div>;
}

export function DraftExcerpts({ items, draftKey, disabled, pairedRevision }: { pairedRevision?: string; items: DraftMessageReference[]; draftKey: string; disabled: boolean }) {
  const { locale } = useI18n();
  const previews = usePairedPreviews(pairedRevision, items[0]?.snapshot, items[1]?.snapshot);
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
      if (!details || !target) return;
      const reveal = () => {
        if (!target.isConnected || tray.current?.dataset.draftKey !== draftKey || !details.open) return;
        target.focus({ preventScroll: true });
        // The source list can arrive after the first layout. Keep the reviewed
        // words in the tray until the reader starts interacting again.
        const container = tray.current;
        const align = () => {
          if (!details.open || !details.isConnected || container.dataset.draftKey !== draftKey) return;
          container.scrollTop += details.getBoundingClientRect().top - container.getBoundingClientRect().top - 5;
        };
        align();
        const observer = new ResizeObserver(align);
        observer.observe(details);
        const controller = new AbortController();
        const stop = () => { observer.disconnect(); controller.abort(); };
        for (const type of ["touchstart", "wheel", "pointerdown", "keydown"]) {
          container.addEventListener(type, stop, { passive: true, capture: true, signal: controller.signal });
        }
        window.setTimeout(stop, 650);
      };
      if (details.open) return reveal();
      // A newly opened <details> is inert while its content-visibility
      // transition runs. Reveal it immediately when returning from a modal.
      details.dataset.returning = "true";
      details.open = true;
      requestAnimationFrame(() => {
        reveal();
        delete details.dataset.returning;
      });
    });
  }, [draftKey]);
  return <section ref={tray} data-draft-key={draftKey} className={styles.tray} aria-label={locale === "zh" ? "所选消息片段" : "Selected message excerpts"}>
    {items.map((item, index) => <DraftExcerpt position={index + 1} key={item.rowId} item={item} pairedRevision={pairedRevision}
      pairedPreview={previews?.[index]} draftKey={draftKey} disabled={disabled} onReplaced={closeReader}
      onReview={() => setReview({ key: draftKey, item })} />)}
    {active && <MessageSourceReader item={review.item} items={items} pairedRevision={pairedRevision} draftKey={draftKey}
      onMove={item => setReview({ key: draftKey, item })} onClose={closeReader}/>}
  </section>;
}
