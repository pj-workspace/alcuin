"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createScrollMeasureScheduler, type ScrollMeasureMode } from "./scroll-measure-scheduler.ts";

const TOP_PAD_PX = 24;
const BOTTOM_CLEARANCE_PX = 24;
const NEAR_BOTTOM_PX = 88;

type PinnedTurnScroll = {
  anchorRef: RefObject<HTMLElement | null>;
  endRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  readingOriginRef: RefObject<boolean>;
  followingRef: RefObject<boolean>;
  spacerPx: number;
  canJumpToLatest: boolean;
  jumpToLatest: () => void;
  holdPosition: () => void;
};

/**
 * Adds only the clearance needed to pin a short active turn near the viewport top.
 * The active turn's position in the full conversation must never contribute to the
 * spacer: doing so duplicates the whole history height and leaves a blank viewport.
 */
export function pinnedTurnSpacerPx(visibleHeight: number, turnHeight: number): number {
  return Math.max(0, Math.floor(visibleHeight - turnHeight - TOP_PAD_PX));
}

/** Pinning clearance is not unread content. Ignore it when resuming follow. */
export function latestContentDistance(scrollHeight: number, spacer: number, scrollTop: number, viewportHeight: number): number {
  return Math.max(0, scrollHeight - spacer - scrollTop - viewportHeight);
}

/** Only a deliberate downward action at the tail releases a held reading position. */
export function followAfterScroll(following: boolean, holding: boolean, delta: number, distance: number): boolean {
  if (holding) return false;
  if (delta < -2 && distance > NEAR_BOTTOM_PX) return false;
  return following || (delta > 0 && distance <= NEAR_BOTTOM_PX);
}

function isNestedScrollTarget(target: EventTarget | null, container: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), dialog, [role="dialog"], [role="combobox"]')) return true;
  for (let el: Element | null = target; el && el !== container; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

/** Pins the latest user turn near the viewport top and soft-follows long streams. */
export function usePinnedTurnScroll(
  turnKey: string,
  streamVersion: number,
  timelineMounted: boolean,
  continuationOf?: string,
): PinnedTurnScroll {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const endRef = useRef<HTMLElement | null>(null);
  const activeTurnRef = useRef<{ key: string; continuationOf?: string } | null>(null);
  const autoFollowRef = useRef(true);
  const readingOriginRef = useRef(false);
  const upwardIntentRef = useRef(false);
  const smoothPinRef = useRef(false);
  const reducedMotionRef = useRef(false);
  const previousScrollTopRef = useRef(0);
  const spacerValueRef = useRef(0);
  const schedulerRef = useRef<ReturnType<typeof createScrollMeasureScheduler> | null>(null);
  const [spacerPx, setSpacerPx] = useState(0);
  const [canJumpToLatest, setCanJumpToLatest] = useState(false);

  const updateSpacer = useCallback((value: number) => {
    const next = Math.max(0, Math.floor(value));
    if (next === spacerValueRef.current) return;
    spacerValueRef.current = next;
    setSpacerPx(next);
  }, []);

  const measure = useCallback((mode: "pin" | "follow") => {
    const container = scrollRef.current;
    const anchor = anchorRef.current;
    const end = endRef.current;
    if (!container || !anchor || !end) {
      setCanJumpToLatest(false);
      updateSpacer(0);
      return;
    }
    // A hidden mobile Chat panel has no meaningful geometry. Preserve its
    // reading position until ResizeObserver reports the visible panel again.
    if (container.clientHeight === 0 || container.clientWidth === 0) return;

    // Read geometry together, before updating the spacer or scrolling.
    const containerRect = container.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const endRect = end.getBoundingClientRect();
    const scrollTop = container.scrollTop;
    const anchorTop = anchorRect.top - containerRect.top + scrollTop;
    const endBottom = endRect.bottom - containerRect.top + scrollTop;
    const turnHeight = Math.max(anchorRect.height, endBottom - anchorTop);
    const visibleHeight = Math.max(160, container.clientHeight - BOTTOM_CLEARANCE_PX);
    const distance = latestContentDistance(container.scrollHeight, spacerValueRef.current, scrollTop, container.clientHeight);
    setCanJumpToLatest(!autoFollowRef.current && distance > NEAR_BOTTOM_PX);
    // An automatic follow-up should append below the answer, without pushing
    // that answer offscreen just to pin a new user bubble at the top.
    const continuation = activeTurnRef.current?.continuationOf;
    updateSpacer(continuation ? 0 : pinnedTurnSpacerPx(visibleHeight, turnHeight));

    if (!readingOriginRef.current && autoFollowRef.current) {
      let target = !continuation && turnHeight + TOP_PAD_PX <= visibleHeight
        ? Math.max(0, anchorTop - TOP_PAD_PX)
        : Math.max(0, endBottom - visibleHeight);
      // When an Agent pauses, start at the request even if its choices fill the screen.
      if (container.hasAttribute("data-awaiting-answer")) {
        const request = anchor.closest(".conversation-turn")?.querySelector<HTMLElement>('.agent-question[data-state="pending"], .action-confirmation[data-state="pending"]');
        if (request) {
          if (request.contains(document.activeElement)) return;
          const requestTop = request.getBoundingClientRect().top - containerRect.top + scrollTop;
          target = Math.min(target, Math.max(0, requestTop - 12));
        }
      }
      smoothPinRef.current = mode === "pin" && !reducedMotionRef.current;
      container.scrollTo({
        top: target,
        behavior: smoothPinRef.current ? "smooth" : "auto",
      });
      // `scrollTo({ behavior: "smooth" })` does not reach the target immediately.
      // Tracking the future target makes its intermediate frames look like a user
      // scrolling upward and disables stream following on the next scroll event.
      previousScrollTopRef.current = container.scrollTop;
    }
  }, [updateSpacer]);

  const scheduleMeasure = useCallback((mode: ScrollMeasureMode) => {
    schedulerRef.current ??= createScrollMeasureScheduler(
      measure,
      (callback) => window.requestAnimationFrame(callback),
      (handle) => window.cancelAnimationFrame(handle),
    );
    schedulerRef.current.schedule(mode);
  }, [measure]);

  const holdPosition = useCallback(() => {
    schedulerRef.current?.cancel();
    upwardIntentRef.current = true;
    autoFollowRef.current = false;
    const container = scrollRef.current;
    if (smoothPinRef.current && container) {
      container.scrollTo({ top: container.scrollTop, behavior: "instant" });
      smoothPinRef.current = false;
    }
    scheduleMeasure("follow");
  }, [scheduleMeasure]);

  const jumpToLatest = useCallback(() => {
    upwardIntentRef.current = false;
    autoFollowRef.current = true;
    setCanJumpToLatest(false);
    // Resume immediately rather than queueing a smooth scroll behind live tokens.
    scrollRef.current?.focus({ preventScroll: true });
    scheduleMeasure("follow");
  }, [scheduleMeasure]);

  useLayoutEffect(() => () => {
    schedulerRef.current?.cancel();
  }, [turnKey, timelineMounted]);

  useLayoutEffect(() => {
    if (!timelineMounted) return;
    const previous = activeTurnRef.current;
    // Preserve manual reading through both submission and the server assigning
    // a permanent id. A different chat or an explicit send starts a new pin.
    const continued = continuationOf && (previous?.key === continuationOf || previous?.continuationOf === continuationOf);
    activeTurnRef.current = { key: turnKey, continuationOf };
    if (previous?.key !== turnKey && !continued) {
      upwardIntentRef.current = false;
      autoFollowRef.current = true;
      setCanJumpToLatest(false);
      scheduleMeasure("pin");
      return;
    }
    scheduleMeasure("follow");
  }, [scheduleMeasure, streamVersion, turnKey, timelineMounted, continuationOf]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => { reducedMotionRef.current = motion.matches; };
    syncMotion();
    motion.addEventListener("change", syncMotion);
    const onScroll = () => {
      const top = container.scrollTop;
      if (readingOriginRef.current) { previousScrollTopRef.current = top; return; }
      const distance = latestContentDistance(container.scrollHeight, spacerValueRef.current, top, container.clientHeight);
      autoFollowRef.current = followAfterScroll(autoFollowRef.current, upwardIntentRef.current, top - previousScrollTopRef.current, distance);
      setCanJumpToLatest(!autoFollowRef.current && distance > NEAR_BOTTOM_PX);
      previousScrollTopRef.current = top;
    };
    // Wheel/touch/key intent arrives before the browser's scroll event. Stop
    // an already scheduled stream-follow frame from overwriting that input.
    const onDirection = (upward: boolean) => {
      if (upward) {
        if (!upwardIntentRef.current) holdPosition();
      } else {
        upwardIntentRef.current = false;
        const distance = latestContentDistance(container.scrollHeight, spacerValueRef.current, container.scrollTop, container.clientHeight);
        if (!autoFollowRef.current && distance <= NEAR_BOTTOM_PX) {
          autoFollowRef.current = true;
          scheduleMeasure("follow");
        }
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0 && !event.ctrlKey && !isNestedScrollTarget(event.target, container)) onDirection(event.deltaY < 0);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isNestedScrollTarget(event.target, container)) return;
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) onDirection(true);
      else if (["ArrowDown", "PageDown", "End"].includes(event.key)) onDirection(false);
    };
    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches.length === 1 && !isNestedScrollTarget(event.target, container) ? event.touches[0].clientY : null; };
    const onTouchMove = (event: TouchEvent) => {
      const next = event.touches[0]?.clientY;
      if (event.touches.length !== 1) { touchY = null; return; }
      if (next === undefined || touchY === null || Math.abs(next - touchY) <= 2) return;
      onDirection(next > touchY);
      touchY = next;
    };
    const onSelection = () => {
      const selection = document.getSelection();
      const node = selection?.anchorNode;
      const anchor = node instanceof Element ? node : node?.parentElement;
      if (!upwardIntentRef.current && selection && !selection.isCollapsed && container.contains(anchor ?? null) && anchor?.closest(".markdown-content")) holdPosition();
    };
    const onReadingControl = (event: Event) => {
      const control = event.target instanceof Element && event.target.closest("summary, .citation-inline, .citation-sources-toggle, .citation-source-row, .brainstorm-toggle");
      if (control && control.closest(".conversation-turn") && !upwardIntentRef.current) holdPosition();
    };
    document.addEventListener("selectionchange", onSelection);
    container.addEventListener("click", onReadingControl, true);
    container.addEventListener("scroll", onScroll, { passive: true });
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("keydown", onKeyDown);
    container.addEventListener("touchstart", onTouchStart, { passive: true });
    container.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      container.removeEventListener("click", onReadingControl, true);
      container.removeEventListener("scroll", onScroll);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("keydown", onKeyDown);
      container.removeEventListener("touchstart", onTouchStart);
      container.removeEventListener("touchmove", onTouchMove);
      motion.removeEventListener("change", syncMotion);
    };
  }, [holdPosition, scheduleMeasure, timelineMounted]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    const anchor = anchorRef.current;
    const end = endRef.current;
    if (!container || !anchor || !end || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      scheduleMeasure("follow");
    });
    observer.observe(container);
    observer.observe(anchor);
    observer.observe(end);
    return () => observer.disconnect();
  }, [scheduleMeasure, turnKey, timelineMounted]);

  useLayoutEffect(() => {
    if (autoFollowRef.current) scheduleMeasure("follow");
  }, [scheduleMeasure, spacerPx]);

  return { anchorRef, endRef, scrollRef, readingOriginRef, followingRef: autoFollowRef, spacerPx, canJumpToLatest, jumpToLatest, holdPosition };
}
