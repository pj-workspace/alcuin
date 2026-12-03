"use client";

import { AudioLines, Bookmark, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { VoiceTurnEditor } from "./voice-turn-editor";
import { voiceDraftText, interruptedReplyNote, takeoverLabel, type ParkedVoiceTranscript, type VoiceExcerpt } from "./voice-excerpt";
import styles from "./parked-voice-review.module.css";

type ReviewProps = {
  reviews: ParkedVoiceTranscript[];
  onSelection: (id: string, excludedPositions: number[]) => void;
  onCorrection: (id: string, position: number, correction: string | undefined) => void;
  onToggleHighlight: (id: string, position: number) => void;
  onDiscard: (id: string) => void;
  onAdd: (id: string, text: string) => void;
  onAttach: (id: string, excerpt: VoiceExcerpt) => string | null;
  disabled: boolean;
  triggerRef?: RefObject<HTMLButtonElement | null>;
};

export function ParkedVoiceReview({ reviews, onSelection, onCorrection, onToggleHighlight, onDiscard, onAdd, onAttach, disabled, triggerRef }: ReviewProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "查看语音转写" : "Review voice transcript";
  const titleId = useId();
  const hintId = useId();
  const localEntry = useRef<HTMLButtonElement>(null);
  const entry = triggerRef ?? localEntry;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const calls = [...reviews].reverse();
  const review = calls.find((call) => call.id === id);
  const open = Boolean(review);
  useLayoutEffect(() => {
    if (!open) return;
    const element = dialog.current;
    element?.showModal();
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      element?.close();
    };
  }, [open]);

  function close(toComposer = false) {
    const trigger = entry.current;
    const target = toComposer
      ? trigger?.closest(".composer")?.querySelector<HTMLTextAreaElement>("textarea[data-message-draft-key]")
      : trigger;
    dialog.current?.close();
    setEditing(null);
    setId(null);
    setError(null);
    requestAnimationFrame(() => target?.isConnected && target.focus({ preventScroll: true }));
  }

  function dismiss() {
    const element = dialog.current;
    if (editing !== null || !element || timer.current !== null) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      close();
      return;
    }
    element.dataset.closing = "true";
    timer.current = setTimeout(() => close(), 150);
  }

  if (!calls.length) return null;
  const time = (startedAt: string) => new Date(startedAt).toLocaleString(zh ? "zh-CN" : "en", {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const speaker = (role: "user" | "assistant") => role === "user" ? (zh ? "你" : "You") : (zh ? "助手" : "Assistant");
  const selected = review?.turns.filter((turn) => !review.excludedPositions.includes(turn.position)) ?? [];
  const highlights = new Set(review?.highlightedPositions);
  return <>
    <button type="button" ref={entry} className={styles.entry} aria-label={title} aria-describedby={hintId} aria-haspopup="dialog" onClick={() => {
      setError(null);
      setId(calls[0].id);
    }}>
      <AudioLines size={16} aria-hidden="true" />{title}<small id={hintId}>{calls.length > 1
        ? (zh ? `${calls.length} 次通话 · 仅此标签页` : `${calls.length} calls · This tab only`)
        : (zh ? "仅此标签页" : "This tab only")}</small>
    </button>
    {review && createPortal(<dialog ref={dialog} aria-label={title} className={styles.dialog}
      onClickCapture={event => {
        if (timer.current !== null) { event.preventDefault(); event.stopPropagation(); }
      }}
      onCancel={(event) => { event.preventDefault(); dismiss(); }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss();
      }}>
      <header className={styles.header}>
        <div><h2 id={titleId}>{zh ? "语音转写" : "Voice transcript"}</h2>
          {calls.length === 1 && <p className={styles.meta}><time dateTime={review.startedAt}>{time(review.startedAt)}</time> · {review.model}</p>}
        </div>
        <button className={styles.close} disabled={editing !== null} type="button" aria-label={zh ? "关闭审阅" : "Close review"} onClick={dismiss}><X size={18} aria-hidden="true" /></button>
      </header>
      <div className={styles.body}>
        {calls.length > 1 && <label className={styles.call}>{zh ? "通话记录" : "Call"}
          <select disabled={editing !== null} value={review.id} onChange={(event) => { setId(event.target.value); setError(null); }}>
            {calls.map((call, index) => <option key={call.id} value={call.id}>{calls.length - index} · {time(call.startedAt)} · {call.model}</option>)}
          </select>
        </label>}
        <div className={styles.selection}>
          <span aria-live="polite">{zh ? `已选 ${selected.length}/${review.turns.length} 条` : `${selected.length} of ${review.turns.length} selected`} · {zh ? `${highlights.size} 条重点` : `${highlights.size} highlighted`}</span>
          <button type="button" disabled={editing !== null || !highlights.size} onClick={() =>
            onSelection(review.id, review.turns.filter(turn => !highlights.has(turn.position)).map(turn => turn.position))
          }>{zh ? "仅选重点" : "Select highlights"}</button>
          {selected.length === review.turns.length
            ? <button type="button" disabled={editing !== null} onClick={() => onSelection(review.id, review.turns.map(turn => turn.position))}>{zh ? "取消全选" : "Deselect all"}</button>
            : <button type="button" disabled={editing !== null} onClick={() => onSelection(review.id, [])}>{zh ? "全选" : "Select all"}</button>}
        </div>
        <ol className={styles.turns} key={review.id}>
          {review.turns.map((turn) => <li key={turn.position} className={turn.correction === undefined && editing !== turn.position ? styles.compactTurn : undefined}>
            <div className={styles.turnHeader}><label>
            <input type="checkbox" id={titleId + "-check-" + turn.position} aria-label={`${turn.position}. ${speaker(turn.role)}`}
              aria-describedby={editing === turn.position ? undefined : titleId + "-check-" + turn.position + "-words"}
              disabled={editing !== null}
              checked={!review.excludedPositions.includes(turn.position)} onChange={(event) => onSelection(review.id, event.target.checked
                ? review.excludedPositions.filter((position) => position !== turn.position)
                : [...review.excludedPositions, turn.position])} />
            <strong>{turn.position}. {speaker(turn.role)}</strong>
            {turn.role === "user" && turn.tookOverReply && <small data-took-over-reply="">{takeoverLabel(locale)}</small>}
          </label>
            <button type="button" className={styles.highlight} aria-pressed={highlights.has(turn.position)}
              aria-label={zh ? `标记第 ${turn.position} 条发言为重点` : `Highlight turn ${turn.position}`}
              title={highlights.has(turn.position) ? (zh ? "取消重点" : "Remove highlight") : (zh ? "标记重点" : "Highlight")}
              disabled={editing !== null} onClick={() => onToggleHighlight(review.id, turn.position)}>
              <Bookmark size={16} aria-hidden="true" />
            </button>
          </div>
            <VoiceTurnEditor turn={turn} locale={locale} selectionInputId={titleId + "-check-" + turn.position} editing={editing === turn.position}
              disabled={editing !== null && editing !== turn.position}
              onEditingChange={active => setEditing(active ? turn.position : null)}
              onCorrection={value => onCorrection(review.id, turn.position, value)} />
          </li>)}
        </ol>
        {review.interruptedReply && <p className={styles.note}>{interruptedReplyNote(locale)}</p>}
        <p className={styles.note}>{zh ? "刷新或关闭标签页会清除暂存转写。作为来源附件时，只上传勾选的发言。" : "Refreshing or closing this tab clears temporary transcripts. Attaching a source uploads only the selected turns."}</p>
        {error && <p role="alert" className={styles.error}>{error}</p>}
      </div>
      <footer className={styles.actions}>
        <button type="button" className={styles.primary} disabled={editing !== null || disabled || !selected.length} onClick={() => {
          close(true);
          onAdd(review.id, voiceDraftText(selected, locale));
        }}>{zh ? "将转写加入草稿" : "Add transcript to draft"}</button>
        <button type="button" disabled={editing !== null || disabled || !selected.length} onClick={() => {
          const message = onAttach(review.id, { startedAt: review.startedAt, model: review.model, turns: selected });
          if (message) setError(message);
          else close(true);
        }}>{zh ? "作为来源附件" : "Attach as a source"}</button>
        <button type="button" className={styles.discard} disabled={editing !== null} onClick={() => {
          close(reviews.length === 1);
          onDiscard(review.id);
        }}>{zh ? "丢弃转写" : "Discard transcript"}</button>
      </footer>
    </dialog>, document.body)}
  </>;
}
