"use client";

import type { CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { captureCanvasPosition, type CanvasCitationPosition } from "./canvas-citation-position";
import { CitationOriginButton } from "./citation-origin";

type Surface = "conversation" | "canvas";
type Position = {
  scope: string;
  targetRun: string;
  anchor: HTMLElement;
  offset: number | null;
  top: number;
  canvas: CanvasCitationPosition | null;
  fromTask: boolean;
  activityRun?: string;
  focusReply: boolean;
};
type Navigation = {
  threadId: string;
  canTravel(reference: CitationReferenceMessagePart): boolean;
  travel(reference: CitationReferenceMessagePart, anchor: HTMLElement): void;
};
export const CanvasCitationReturnContext = createContext<{ eventId: string; entry: "inline" | "list"; settled(): void } | null>(null);
export const CitationNavigationContext = createContext<Navigation | null>(null);

export function OriginalRetrieval({ pointer, anchor, onLeave, direct, attachment }: {
  pointer: CitationReferencePointer;
  direct?: boolean;
  attachment?: boolean;
  anchor?: HTMLElement;
  onLeave?(): void;
}) {
  const navigation = useContext(CitationNavigationContext);
  if (!navigation) return null;
  return <CitationOriginButton attachment={attachment} direct={direct} threadId={navigation.threadId} pointer={pointer} canTravel={navigation.canTravel}
    onTravel={(reference, trigger) => {
      navigation.travel(reference, anchor ?? trigger);
      onLeave?.();
    }}/>;
}

function findTurn(container: HTMLElement | null, runId: string) {
  return container?.querySelector<HTMLElement>(`.conversation-turn[data-run-id="${CSS.escape(runId)}"]`);
}

export function useCitationNavigation(scope: string, threadId: string | null,
  scroll: RefObject<HTMLDivElement | null>, readingOriginRef: RefObject<boolean>, setSurface: (surface: Surface) => void,
  returnToCanvas: (position: CanvasCitationPosition, anchor: HTMLElement) => boolean, returnToTask: () => void,
  returnToActivity: (runId: string) => void) {
  const [position, setPosition] = useState<Position | null>(null);
  const frame = useRef<number>(0);
  const current = position?.scope === scope ? position : null;
  const visit = useMemo(() => {
    function travelTo(runId: string, anchor: HTMLElement, focusReply: boolean) {
      const container = scroll.current;
      if (!threadId || container?.dataset.threadId !== threadId || !anchor.isConnected || !findTurn(container, runId)) return;
      cancelAnimationFrame(frame.current);
      readingOriginRef.current = true;
      // Preserve where the reader started even if they follow a second source before going back.
      const departure = {
        scope, anchor, canvas: captureCanvasPosition(anchor), top: container.scrollTop,
        fromTask: Boolean(anchor.closest("#canvas-panel-task")),
        activityRun: anchor.closest<HTMLElement>("[data-activity-run]")?.dataset.activityRun,
        offset: container.contains(anchor) ? anchor.getBoundingClientRect().top - container.getBoundingClientRect().top : null,
      };
      setPosition(previous => ({
        ...(previous?.scope === scope && !departure.activityRun ? previous : departure),
        targetRun: runId, focusReply,
      }));
      setSurface("conversation");
    }
    const navigation: Navigation | null = threadId ? {
      threadId,
      canTravel: reference => Boolean(findTurn(scroll.current, reference.run_id)),
      travel: (reference, anchor) => travelTo(reference.run_id, anchor, false),
    } : null;
    return { navigation, showReply: (runId: string, anchor: HTMLElement) => travelTo(runId, anchor, true) };
  }, [scope, threadId, scroll, readingOriginRef, setSurface]);

  useLayoutEffect(() => () => {
    cancelAnimationFrame(frame.current);
    readingOriginRef.current = false;
  }, [scope, readingOriginRef]);
  useLayoutEffect(() => {
    if (position && position.scope !== scope) setPosition(null);
  }, [scope, position]);
  useLayoutEffect(() => {
    if (!current) return;
    const container = scroll.current;
    const target = findTurn(container, current.targetRun);
    if (!container || !target) return;
    // Read after the mobile conversation panel is visible and the target has its natural height.
    const landing = current.focusReply ? target.querySelector<HTMLElement>(".agent-turn") ?? target : target;
    if (current.focusReply) target.dataset.activityTarget = "true";
    const top = landing.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    container.scrollTo({ top: top - 16, behavior: "instant" });
    landing.focus({ preventScroll: true });
    return () => { delete target.dataset.activityTarget; };
  }, [current, scroll]);

  function goBack() {
    if (!current) return;
    if (current.canvas) {
      if (!returnToCanvas(current.canvas, current.anchor)) return;
      scroll.current?.scrollTo({ top: current.top, behavior: "instant" });
      readingOriginRef.current = false;
      setPosition(null);
      return;
    }
    const restoreTask = current.fromTask && current.anchor.isConnected;
    const restoreQuote = current.anchor.isConnected && current.anchor.closest("[data-task-quote-reader]");
    if (current.activityRun) returnToActivity(current.activityRun);
    else if (restoreTask) returnToTask();
    else setSurface(restoreQuote ? "canvas" : "conversation");
    setPosition(null);
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      readingOriginRef.current = false;
      const container = scroll.current;
      if (!container) return;
      const { anchor, offset } = current;
      // An expanding reply or a resized viewport may move the old scroll offset.
      const top = offset !== null && anchor.isConnected
        ? anchor.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - offset
        : current.top;
      container.scrollTo({ top, behavior: "instant" });
      if (restoreTask || restoreQuote) anchor.scrollIntoView({ block: "nearest", behavior: "instant" });
      const fallback = current.activityRun ? document.getElementById("canvas-tab-trace") : null;
      (anchor.isConnected ? anchor : fallback ?? container).focus({ preventScroll: true });
    });
  }
  const clearActivityVisit = useCallback(() => {
    if (!current?.activityRun) return;
    readingOriginRef.current = false;
    setPosition(null);
  }, [current, readingOriginRef]);
  return { ...visit, targetRun: current?.targetRun, focusReply: current?.focusReply, fromActivity: !!current?.activityRun,
    clearActivityVisit, goBack };
}
