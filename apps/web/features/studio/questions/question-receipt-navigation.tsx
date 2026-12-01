"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";

export type QuestionDestination = { threadId: string; runId: string; inputId: string };

export function StudioRouteReader({ onRoute }: {
  onRoute: (thread: string | null, question: QuestionDestination | null) => void;
}) {
  const params = useSearchParams();
  const thread = params.get("thread");
  const run = params.get("run");
  const question = params.get("question");
  useEffect(() => {
    onRoute(thread, thread && question !== null ? { threadId: thread, runId: run ?? "", inputId: question } : null);
  }, [thread, run, question, onRoute]);
  return null;
}

export function QuestionReceiptLanding({ destination, ready, history, holdPosition, zh }: {
  destination: QuestionDestination;
  ready: boolean;
  history: RefObject<HTMLDivElement | null>;
  holdPosition: () => void;
  zh: boolean;
}) {
  const handled = useRef(false);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    const cancel = () => { handled.current = true; };
    const listeners = new AbortController();
    for (const event of ["pointerdown", "keydown", "wheel", "touchmove"]) {
      document.addEventListener(event, cancel, { passive: true, signal: listeners.signal });
    }
    return () => listeners.abort();
  }, []);

  useEffect(() => {
    if (!ready || handled.current || !history.current) return;
    let highlighted: HTMLElement | undefined;
    let timer: number | undefined;
    const clearHighlight = () => { if (highlighted) delete highlighted.dataset.receiptLanding; };
    const frame = requestAnimationFrame(() => {
      if (handled.current) return;
      handled.current = true;
      const surface = history.current;
      const card = surface?.querySelector<HTMLElement>(
        `[data-run-id="${CSS.escape(destination.runId)}"] .agent-question[data-question-id="${CSS.escape(destination.inputId)}"]:is([data-state="answered"],[data-state="skipped"])`
      );
      const heading = card?.querySelector<HTMLElement>("h3");
      if (!surface || !card || !heading) {
        setMissing(true);
        return;
      }
      holdPosition();
      const frameTop = surface.getBoundingClientRect().top;
      surface.scrollTo({ top: surface.scrollTop + card.getBoundingClientRect().top - frameTop - 16, behavior: "instant" });
      heading.focus({ preventScroll: true });
      highlighted = card;
      card.dataset.receiptLanding = "true";
      timer = window.setTimeout(clearHighlight, 1500);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      clearHighlight();
    };
  }, [destination, ready, history, holdPosition]);

  return missing ? <p className="question-location-note" role="status">{zh
    ? "在这段对话中找不到这条回答记录。" : "We couldn’t find this answer in the conversation."}</p> : null;
}
