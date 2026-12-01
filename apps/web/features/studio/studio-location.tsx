"use client";

import { preinit } from "react-dom";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type RefObject } from "react";
import { matchedWords, takeMessageMatch } from "./message-search-location";
import "./studio-location.css";

export type StudioLocation = { threadId: string; runId: string } & (
  { kind: "question"; inputId: string } |
  { kind: "message"; speaker: "user" | "assistant"; visit: number }
);

export function StudioRouteReader({ onRoute }: {
  onRoute: (thread: string | null, destination: StudioLocation | null) => void;
}) {
  const params = useSearchParams();
  const thread = params.get("thread");
  const run = params.get("run");
  const question = params.get("question");
  const speaker = params.get("speaker");
  const visit = useRef(0);
  useEffect(() => {
    if (thread && question !== null) {
      onRoute(thread, { kind: "question", threadId: thread, runId: run ?? "", inputId: question });
    } else if (thread && run && (speaker === "assistant" || speaker === "user")) {
      const reveal = () => onRoute(thread, { kind: "message", threadId: thread, runId: run, speaker, visit: ++visit.current });
      reveal();
      window.addEventListener("alcuin:reveal-message", reveal);
      return () => window.removeEventListener("alcuin:reveal-message", reveal);
    } else onRoute(thread, null);
  }, [thread, run, speaker, question, onRoute]);
  return null;
}

export function StudioLocationLanding({ destination, ready, history, holdPosition, showConversation, zh }: {
  destination: StudioLocation;
  ready: boolean;
  history: RefObject<HTMLDivElement | null>;
  holdPosition: () => void;
  showConversation: () => void;
  zh: boolean;
}) {
  if (destination.kind === "message") preinit("/message-search-highlight.css", { as: "style", precedence: "search" });
  const handled = useRef(false);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    showConversation();
    const cancel = () => { handled.current = true; };
    const listeners = new AbortController();
    for (const event of ["pointerdown", "keydown", "wheel", "touchmove"]) {
      document.addEventListener(event, cancel, { passive: true, signal: listeners.signal });
    }
    return () => listeners.abort();
  }, [showConversation]);

  useEffect(() => {
    if (!ready || handled.current) return;
    let target: HTMLElement | null = null;
    let timer: number | undefined;
    let highlight: Highlight | undefined;
    const clearHighlight = () => {
      if (target) {
        delete target.dataset.receiptLanding;
        delete target.dataset.searchTarget;
        delete target.dataset.phraseHighlight;
      }
      if (highlight && CSS.highlights.get("alcuin-message-match") === highlight) CSS.highlights.delete("alcuin-message-match");
    };
    const frame = requestAnimationFrame(() => {
      if (handled.current) return;
      handled.current = true;
      const surface = history.current;
      const turn = surface?.querySelector(`[data-run-id="${CSS.escape(destination.runId)}"]`);
      let focus: HTMLElement | null = null;
      let words: Range | null = null;
      if (destination.kind === "question") {
        target = turn?.querySelector<HTMLElement>(
          `.agent-question[data-question-id="${CSS.escape(destination.inputId)}"]:is([data-state="answered"],[data-state="skipped"])`
        ) ?? null;
        focus = target?.querySelector<HTMLElement>("h3") ?? null;
        if (target) target.dataset.receiptLanding = "true";
      } else {
        target = turn?.querySelector<HTMLElement>(destination.speaker === "user" ? ".user-turn" : ".agent-turn") ?? null;
        focus = target;
        const phrase = takeMessageMatch(destination.threadId, destination.runId, destination.speaker);
        if (target) {
          target.dataset.searchTarget = "true";
          words = matchedWords(target, destination.speaker, phrase);
          if (words && typeof Highlight !== "undefined" && CSS.highlights) {
            target.dataset.phraseHighlight = "true";
            highlight = new Highlight(words);
            CSS.highlights.set("alcuin-message-match", highlight);
          }
        }
      }
      if (!surface || !target || !focus) { setMissing(true); return; }
      holdPosition();
      const area = words?.getClientRects()[0] ?? target.getBoundingClientRect();
      surface.scrollTo({ top: surface.scrollTop + area.top - surface.getBoundingClientRect().top - 16, behavior: "instant" });
      focus.focus({ preventScroll: true });
      timer = window.setTimeout(clearHighlight, destination.kind === "message" ? 3500 : 1500);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      clearHighlight();
    };
  }, [destination, ready, history, holdPosition]);

  if (!missing) return null;
  return <p className="question-location-note" role="status">{destination.kind === "question"
    ? (zh ? "在这段对话中找不到这条回答记录。" : "We couldn’t find this answer in the conversation.")
    : (zh ? "这条消息已无法在当前对话中找到。" : "This message could not be found in the conversation.")}</p>;
}
