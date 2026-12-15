"use client";

import { preinit } from "react-dom";
import { useSearchParams } from "next/navigation";
import { createContext, useEffect, useRef, useState, type RefObject } from "react";
import { matchedWords, quotedWords, takeMessageMatch, type MessageReturnLocation, type QuestionReturnLocation } from "./message-search-location";
import { takeBranchVisit, type BranchVisit } from "./branch-navigation";
import { resumeResponseFocus } from "./request-draft-focus";
import "./studio-location.css";

export const PositionedMessageContext = createContext<string | null>(null);

type ConversationLocation = { threadId: string; runId: string } & (
  { kind: "question"; inputId: string; taskId?: string; returnTo?: MessageReturnLocation; visit?: number } |
  { kind: "approval"; approvalId: string; taskId?: string; visit?: number } |
  { kind: "message"; branchVisit?: BranchVisit; speaker: "user" | "assistant"; visit: number; citation?: MessageReturnLocation["citation"]; quote?: { start: number; end: number }; returnTo?: MessageReturnLocation | QuestionReturnLocation }
);

export type StudioLocation = ConversationLocation | { kind: "task"; threadId: string; taskId: string };

function citationLocation(id: string | null, occurrence: string | null) {
  if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || (occurrence !== null && !/^\d{1,6}$/.test(occurrence))) return;
  return { id, occurrence: Number(occurrence ?? 0) };
}

export function StudioRouteReader({ onRoute }: {
  onRoute: (thread: string | null, destination: StudioLocation | null, agentId?: string | null) => void;
}) {
  const params = useSearchParams();
  const thread = params.get("thread");
  const agentId = params.get("agent");
  const run = params.get("run");
  const question = params.get("question");
  const task = params.get("task");
  const approval = params.get("approval");
  const speaker = params.get("speaker");
  const start = params.get("start"), end = params.get("end");
  const fromThread = params.get("fromThread"), fromRun = params.get("fromRun"), fromSpeaker = params.get("fromSpeaker");
  const fromQuestion = params.get("fromQuestion");
  const cite = params.get("cite"), occurrence = params.get("occurrence");
  const fromCite = params.get("fromCite"), fromOccurrence = params.get("fromOccurrence");
  const visit = useRef(0);
  useEffect(() => {
    if (thread && (question !== null || approval !== null)) {
      const returnTo: MessageReturnLocation | undefined = fromThread === thread && fromRun && (fromSpeaker === "assistant" || fromSpeaker === "user")
        ? { threadId: thread, runId: fromRun, speaker: fromSpeaker,
          citation: fromSpeaker === "assistant" ? citationLocation(fromCite, fromOccurrence) : undefined } : undefined;
      const reveal = () => {
        const target = { threadId: thread, runId: run ?? "", ...(task ? { taskId: task } : {}), visit: ++visit.current };
        if (question !== null) onRoute(thread, { kind: "question", ...target, returnTo, inputId: question });
        else if (approval !== null) onRoute(thread, { kind: "approval", ...target, approvalId: approval });
      };
      reveal();
      window.addEventListener("alcuin:reveal-request", reveal);
      return () => window.removeEventListener("alcuin:reveal-request", reveal);
    } else if (thread && run && (speaker === "assistant" || speaker === "user")) {
      const validRange = start !== null && end !== null && /^\d{1,10}$/.test(start) && /^\d{1,10}$/.test(end)
        && Number(end) > Number(start) && Number(end) - Number(start) <= 1200;
      let returnTo: MessageReturnLocation | QuestionReturnLocation | undefined;
      if (fromQuestion !== null) {
        if (speaker === "assistant" && validRange && cite === null && task === null && fromSpeaker === null &&
            fromThread === thread && fromRun && fromRun !== run && fromQuestion.trim() && fromQuestion.length <= 512) {
          returnTo = { threadId: thread, runId: fromRun, inputId: fromQuestion };
        }
      } else if (fromThread && fromRun && (fromSpeaker === "assistant" || fromSpeaker === "user")) {
        returnTo = { threadId: fromThread, runId: fromRun, speaker: fromSpeaker, citation: citationLocation(fromCite, fromOccurrence) };
      }
      const branchVisit = takeBranchVisit(thread, run, speaker);
      const reveal = () => onRoute(thread, { kind: "message", branchVisit, threadId: thread, runId: run, speaker, visit: ++visit.current,
        citation: citationLocation(cite, occurrence), quote: validRange ? { start: Number(start), end: Number(end) } : undefined, returnTo });
      reveal();
      window.addEventListener("alcuin:reveal-message", reveal);
      return () => window.removeEventListener("alcuin:reveal-message", reveal);
    } else if (thread && task !== null) {
      const reveal = () => onRoute(thread, { kind: "task", threadId: thread, taskId: task });
      reveal();
      window.addEventListener("alcuin:reveal-task", reveal);
      return () => window.removeEventListener("alcuin:reveal-task", reveal);
    } else onRoute(thread, null, agentId);
  }, [thread, agentId, run, speaker, question, task, approval, start, end, fromThread, fromRun, fromSpeaker, fromQuestion, cite, occurrence, fromCite, fromOccurrence, onRoute]);
  return null;
}

export function StudioLocationLanding({ destination, ready, history, holdPosition, showConversation, rawText, zh }: {
  destination: ConversationLocation;
  rawText?: string;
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
      let words: Range[] = [];
      if (destination.kind !== "message") {
        if (destination.kind === "question") {
          target = turn?.querySelector<HTMLElement>(`.agent-question[data-question-id="${CSS.escape(destination.inputId)}"]`) ?? null;
          focus = target?.querySelector<HTMLElement>(target.dataset.state === "pending" ? ".agent-question-prompt" : "h3") ?? null;
        } else {
          target = turn?.querySelector<HTMLElement>(`.action-confirmation[data-approval-id="${CSS.escape(destination.approvalId)}"]`) ?? null;
          focus = target?.querySelector<HTMLElement>(".action-confirmation-heading [role=status]") ?? null;
        }
        if (target) target.dataset.receiptLanding = "true";
      } else {
        target = turn?.querySelector<HTMLElement>(destination.speaker === "user" ? ".user-turn" : ".agent-turn") ?? null;
        focus = target;
        const phrase = takeMessageMatch(destination.threadId, destination.runId, destination.speaker);
        if (target) {
          target.dataset.searchTarget = "true";
          if (destination.citation) {
            const markers = target.querySelectorAll<HTMLButtonElement>(`.citation-response > .markdown-content [data-citation-id="${CSS.escape(destination.citation.id)}"]`);
            focus = markers[destination.citation.occurrence] ?? target;
            if (focus !== target) target.dataset.phraseHighlight = "true";
          } else if (destination.quote) {
            words = quotedWords(target, destination.speaker, rawText ?? "", destination.quote.start, destination.quote.end);
          } else {
            const found = matchedWords(target, destination.speaker, phrase);
            if (found) words.push(found);
          }
          if (words.length && typeof Highlight !== "undefined" && CSS.highlights) {
            target.dataset.phraseHighlight = "true";
            highlight = new Highlight(...words);
            CSS.highlights.set("alcuin-message-match", highlight);
          }
        }
      }
      if (!surface || !target || !focus) { setMissing(true); return; }
      holdPosition();
      const area = words[0]?.getClientRects()[0] ?? focus.getBoundingClientRect();
      surface.scrollTo({ top: surface.scrollTop + area.top - surface.getBoundingClientRect().top - 16, behavior: "instant" });
      focus.focus({ preventScroll: true });
      if (destination.kind !== "message") resumeResponseFocus(target);
      timer = window.setTimeout(clearHighlight, destination.kind === "message" ? 3500 : 180);
    });
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
      clearHighlight();
    };
  }, [destination, ready, history, holdPosition, rawText]);

  if (!missing) return null;
  return <p className="question-location-note" role="status">{destination.kind === "question"
    ? (zh ? "在这段对话中找不到这条回答记录。" : "We couldn’t find this answer in the conversation.")
    : destination.kind === "approval" ? (zh ? "在这段对话中找不到这条确认请求。" : "We couldn’t find this approval in the conversation.")
    : (zh ? "这条消息已无法在当前对话中找到。" : "This message could not be found in the conversation.")}</p>;
}
