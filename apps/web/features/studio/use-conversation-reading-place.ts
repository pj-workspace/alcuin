"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { captureChatPosition, restoreChatPosition, type ReadingPosition } from "./message-search-location";

type SavedPlace = { workspaceId: string; position: ReadingPosition };
const storageKey = "alcuin.chat.reading-places";
const maxPlaces = 48;

function readPlaces(): SavedPlace[] {
  try {
    const items: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "[]");
    if (!Array.isArray(items)) return [];
    return items.filter(item => typeof item?.workspaceId === "string" &&
      typeof item.position?.threadId === "string" && Number.isFinite(item.position.scrollTop));
  } catch {
    return [];
  }
}

function writePlace(workspaceId: string, threadId: string, position: ReadingPosition | null) {
  const items = readPlaces();
  const next = items.filter(item => item.workspaceId !== workspaceId || item.position.threadId !== threadId);
  if (position) next.push({ workspaceId, position });
  else if (items.length === next.length) return;
  try {
    if (next.length) sessionStorage.setItem(storageKey, JSON.stringify(next.slice(-maxPlaces)));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Scrolling still works when the browser disallows tab storage.
  }
}

/** Resume ordinary chat visits. Search, evidence and action links own their landing position. */
export function useConversationReadingPlace(
  workspaceId: string,
  threadId: string | null,
  hasDestination: boolean,
  timelineRef: RefObject<HTMLDivElement | null>,
  followingRef: RefObject<boolean>,
  readingOriginRef: RefObject<boolean>,
  holdPosition: () => void,
) {
  const directed = useRef(hasDestination);
  useLayoutEffect(() => { directed.current = hasDestination; }, [hasDestination]);
  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!threadId || !timeline || timeline.dataset.threadId !== threadId) return;
    const saved = readPlaces().find(item => item.workspaceId === workspaceId && item.position.threadId === threadId);
    const stopRestore = new AbortController();
    if (saved && !directed.current && timeline.clientHeight) {
      holdPosition();
      // Earlier turns use content-visibility:auto. After the initial scroll their
      // measured heights replace estimates and shift the saved paragraph.
      let stableFrames = 0;
      let remainingFrames = 18;
      let frame = 0;
      const settle = () => {
        if (stopRestore.signal.aborted || directed.current || followingRef.current || readingOriginRef.current) {
          stopRestore.abort();
          return;
        }
        if (restoreChatPosition(timeline, saved.position)) stableFrames = 0;
        else stableFrames++;
        if (stableFrames >= 3 || --remainingFrames === 0) stopRestore.abort();
        else frame = requestAnimationFrame(settle);
      };
      const resized = new ResizeObserver(() => { stableFrames = 0; });
      const content = timeline.querySelector(".conversation-inner");
      if (content) resized.observe(content);
      const cancel = () => stopRestore.abort();
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) {
        window.addEventListener(type, cancel, { capture: true, passive: true, signal: stopRestore.signal });
      }
      stopRestore.signal.addEventListener("abort", () => { resized.disconnect(); cancelAnimationFrame(frame); }, { once: true });
      settle();
    } else {
      stopRestore.abort();
    }

    let pending: ReadingPosition | null | undefined;
    let timer = 0;
    let hasPlace = Boolean(saved);
    const flush = () => {
      window.clearTimeout(timer);
      if (pending !== undefined) {
        writePlace(workspaceId, threadId, pending);
        hasPlace = Boolean(pending);
      }
      pending = undefined;
    };
    const capture = () => {
      if (!stopRestore.signal.aborted || directed.current || readingOriginRef.current || !timeline.clientHeight || timeline.dataset.threadId !== threadId) return;
      if (followingRef.current) {
        // An untouched, following conversation has nothing to save.
        if (!hasPlace && pending === undefined) return;
        pending = null;
      } else {
        const position = captureChatPosition(threadId, timeline);
        if (!position) return;
        pending = position;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(flush, 180);
    };
    const leave = () => {
      // Mobile browsers can already have collapsed the old page's top inset
      // during pagehide. Flush the last scroll sample in its original geometry.
      if (!directed.current && !readingOriginRef.current && followingRef.current) pending = null;
      flush();
    };
    timeline.addEventListener("scroll", capture, { passive: true });
    window.addEventListener("pagehide", leave);
    return () => {
      stopRestore.abort();
      timeline.removeEventListener("scroll", capture);
      window.removeEventListener("pagehide", leave);
      // By the time React cleans up, the DOM may already show another conversation.
      flush();
    };
  }, [workspaceId, threadId, timelineRef, followingRef, readingOriginRef, holdPosition]);
}
