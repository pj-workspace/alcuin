"use client";

import { Bookmark, LoaderCircle, PencilLine, Quote } from "lucide-react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { answerQuoteLabel, useQuoteDestination } from "./reply-quote-context";
import { ReplyCorrectionContext } from "./reply-correction";
import { replySelectionRange } from "./reply-quote-action";
import type { ConversationTurn } from "./thread-session-reducer";
import { savePassage, SavedPassageNotice } from "./save-passage-action";
import styles from "./reply-selection-shortcut.module.css";

type Sources = { turns: readonly ConversationTurn[] } | { stepReplies: ReadonlyMap<string, string> };
type Props = Sources & { timelineRef: RefObject<HTMLElement | null> };
type Target = {
  runId: string; start: number; end: number; expected: string; top: number; anchor: number; left: number; right: number;
  source: Element; trigger: HTMLButtonElement;
};

function readTarget(timeline: HTMLElement, sources: Sources): Target | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount !== 1 || selection.isCollapsed || document.querySelector("dialog:modal")) return null;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const inTask = "stepReplies" in sources;
  const source = (node instanceof Element ? node : node.parentElement)?.closest(inTask ? ".markdown-artifact" : ".markdown-answer");
  if (!source || !timeline.contains(source) || source.closest('[inert], [aria-hidden="true"]')) return null;
  const answer = source.closest(".citation-response");
  const trigger = answer?.querySelector<HTMLButtonElement>(":scope > .assistant-actions [data-reply-quote-trigger]");
  const runId = inTask ? answer?.closest("[data-step-reply]")?.getAttribute("data-step-reply")
    : answer?.closest(".conversation-turn")?.getAttribute("data-run-id");
  if (!trigger || !runId) return null;
  const text = inTask ? sources.stepReplies.get(runId)
    : sources.turns.find(turn => turn.runId === runId && turn.status === "completed" && !turn.optimistic)?.assistantText;
  if (!text) return null;
  const { start, end } = replySelectionRange(source, text, range);
  if (end <= start) return null;

  const panel = (timeline.closest(".task-canvas-body, [data-step-page]") ?? timeline).getBoundingClientRect();
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
  const right = Math.min(panel.right, x + (viewport?.width ?? window.innerWidth));
  const bottom = Math.min(panel.bottom, y + (viewport?.height ?? window.innerHeight));
  const leftEdge = Math.max(panel.left, x), topEdge = Math.max(panel.top, y);
  const rects = Array.from(range.getClientRects()).filter(r =>
    r.width && r.height && r.bottom > topEdge && r.top < bottom && r.right > leftEdge && r.left < right);
  if (!rects.length) return null;
  const first = rects[0], last = rects[rects.length - 1];
  const gap = 18, height = 46;
  const below = last.bottom + gap;
  const above = first.top - gap - height;
  if (below + height > bottom && above < topEdge) return null;
  const preferAbove = inTask && !!timeline.closest("[data-step-page]") && above >= topEdge;
  const top = !preferAbove && below + height <= bottom ? below : above;
  return { runId, start, end, expected: [...text].slice(start, end).join(""), top, anchor: last.right, left: leftEdge + 4, right: right - 4, source, trigger };
}

function sameTarget(a: Target | null, b: Target | null) {
  return !!a && !!b && a.source === b.source && a.runId === b.runId && a.start === b.start && a.end === b.end && a.expected === b.expected;
}

export function ReplySelectionShortcut({ timelineRef, ...sources }: Props) {
  const context = useQuoteDestination();
  const correction = useContext(ReplyCorrectionContext);
  const { locale } = useI18n();
  const zh = locale === "zh";
  const latestSources = useRef(sources);
  const current = useRef<Target | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"quote" | "save" | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState(false);

  function clear() {
    pending.current?.abort();
    pending.current = null;
    current.current = null;
    setTarget(null);
    setBusy(null);
    setSaveError("");
    setError("");
  }

  useLayoutEffect(() => {
    latestSources.current = sources;
    const prior = current.current;
    if (prior && !sameTarget(prior, timelineRef.current && readTarget(timelineRef.current, sources))) clear();
  }, [sources, timelineRef]);

  // Text labels vary by locale and available actions. Keep the actual toolbar inside the visible panel.
  useLayoutEffect(() => {
    const bar = panel.current;
    if (!bar || !target) return;
    const place = () => {
      const width = bar.offsetWidth;
      bar.style.left = Math.max(target.left, Math.min(target.anchor - width / 2, target.right - width)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [target]);

  // The enclosing reader's ref is attached after its children's layout effects.
  useEffect(() => {
    clear();
    const timeline = timelineRef.current;
    if (!context || !timeline) return;
    let frame = 0;
    let dismissed = false;
    let selectingPointer: number | null = null;
    const refresh = () => {
      if (dismissed || selectingPointer !== null) return;
      const next = readTarget(timeline, latestSources.current);
      const previous = current.current;
      if (!previous && !next) return;
      if (previous && next && sameTarget(previous, next)) {
        if (previous.top === next.top && previous.left === next.left && previous.right === next.right && previous.anchor === next.anchor) return;
      } else {
        clear();
      }
      current.current = next;
      setTarget(next);
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(refresh);
    };
    const selectionChanged = () => {
      dismissed = false;
      if (selectingPointer !== null) return;
      // A different native selection invalidates an outstanding verification immediately.
      if (pending.current) refresh();
      else schedule();
    };
    const dismiss = () => { dismissed = true; cancelAnimationFrame(frame); clear(); };
    const outside = (event: Event) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target)) dismiss();
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button === 0 && event.isPrimary && event.target instanceof Node && timeline.contains(event.target)) {
        selectingPointer = event.pointerId;
      }
      outside(event);
    };
    const pointerEnd = (event: PointerEvent) => {
      if (event.pointerId !== selectingPointer) return;
      selectingPointer = null;
      dismissed = false;
      schedule();
    };
    const blur = () => { selectingPointer = null; dismiss(); };
    const keyDown = (event: KeyboardEvent) => {
      if (!current.current) return;
      if (event.key === "Escape") {
        const answer = current.current.source.closest<HTMLElement>(".agent-turn, [data-step-reply]");
        const returnFocus = panel.current?.contains(document.activeElement);
        dismiss();
        if (returnFocus) { event.preventDefault(); answer?.focus({ preventScroll: true }); }
        return;
      }
      if (event.key === "Tab" && !event.shiftKey && (document.activeElement === document.body || timeline.contains(document.activeElement))) {
        event.preventDefault();
        button.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("selectionchange", selectionChanged);
    document.addEventListener("pointerdown", pointerDown, true);
    window.addEventListener("pointerup", pointerEnd, true);
    window.addEventListener("pointercancel", pointerEnd, true);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", keyDown);
    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    window.addEventListener("blur", blur);
    const viewport = window.visualViewport;
    viewport?.addEventListener("scroll", schedule);
    viewport?.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      pending.current?.abort();
      document.removeEventListener("selectionchange", selectionChanged);
      document.removeEventListener("pointerdown", pointerDown, true);
      window.removeEventListener("pointerup", pointerEnd, true);
      window.removeEventListener("pointercancel", pointerEnd, true);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", keyDown);
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("blur", blur);
      viewport?.removeEventListener("scroll", schedule);
      viewport?.removeEventListener("resize", schedule);
    };
  }, [context, timelineRef]);

  async function submit(action: "quote" | "save" | "correct") {
    const active = current.current;
    if (!context || !active || pending.current || !timelineRef.current) return;
    if (!sameTarget(active, readTarget(timelineRef.current, latestSources.current))) { clear(); return; }
    if (action === "correct") {
      const trigger = active.trigger.closest(".assistant-actions")?.querySelector<HTMLButtonElement>("[data-reply-more-trigger]");
      const { runId, start, end, expected: excerpt } = active;
      if (!trigger || !correction?.canCorrect(runId)) return;
      window.getSelection()?.removeAllRanges();
      clear();
      correction.open({ runId, start, end, excerpt }, trigger);
      return;
    }
    if (action === "quote" && error) {
      active.trigger.click();
      clear();
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(action);
    setSaveError("");
    try {
      const pointer = { thread_id: context.threadId, run_id: active.runId, role: "assistant" as const,
        start: active.start, end: active.end };
      if (action === "save") await savePassage(pointer, active.expected, controller.signal, zh);
      else await context.add(pointer, active.expected, controller.signal);
      if (controller.signal.aborted) return;
      window.getSelection()?.removeAllRanges();
      clear();
      if (action === "save") {
        setSaved(true);
        if (panel.current?.contains(document.activeElement)) {
          active.source.closest<HTMLElement>(".agent-turn")?.focus({ preventScroll: true });
        }
      } else if ("mode" in context) context.returnToAnswer();
      else context.focusComposer();
    } catch (reason) {
      if (controller.signal.aborted) return;
      if (action === "save") setSaveError(reason instanceof Error ? reason.message : zh ? "收藏失败，请重试。" : "Couldn’t save the passage. Try again.");
      else setError(reason instanceof Error ? reason.message : (zh ? "未能核对原文。" : "Could not verify the quote."));
    } finally {
      if (pending.current === controller) { pending.current = null; setBusy(null); }
    }
  }

  if (!context) return null;
  const canSave = "turns" in sources && !("mode" in context);
  const label = busy === "save" ? (zh ? "正在收藏…" : "Saving…") : (zh ? "收藏片段" : "Save passage");
  const Icon = busy === "save" ? LoaderCircle : Bookmark;
  return <>
    {saved && <SavedPassageNotice setSaved={setSaved} />}
    {target && createPortal(<div ref={panel} className={styles.shortcut} style={{ top: target.top, maxWidth: target.right - target.left }}>
      <button type="button" ref={button} aria-disabled={!!busy} onPointerDown={event => event.preventDefault()} onClick={() => submit("quote")}>
        <Quote size={15} aria-hidden />{busy === "quote" ? (zh ? "正在核对…" : "Verifying…") :
          error ? (zh ? "重新选择原文" : "Review quote") : "mode" in context ? answerQuoteLabel(context.mode, zh)
            : (zh ? "引用选段" : "Quote selection")}
      </button>
      {canSave && correction?.canCorrect(target.runId) && <button type="button" className={styles.correct}
        aria-haspopup="dialog" aria-disabled={!!busy} onPointerDown={event => event.preventDefault()} onClick={() => submit("correct")}>
        <PencilLine size={15} aria-hidden />{zh ? "更正这段" : "Correct passage"}
      </button>}
      {canSave && <button type="button" className={styles.bookmark} title={label} aria-label={label}
        aria-disabled={!!busy} aria-busy={busy === "save"} onPointerDown={event => event.preventDefault()} onClick={() => submit("save")}>
        <Icon size={16} aria-hidden />
      </button>}
      {(saveError || error) && <span role="alert">{saveError || error}</span>}
    </div>, document.body)}
  </>;
}
