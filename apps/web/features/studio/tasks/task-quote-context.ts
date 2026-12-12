"use client";

import type { MessageReferencePart, TaskStepOrigin } from "@alcuin/contracts";
import { createContext, use, useContext, useMemo } from "react";
import type { CitationSource } from "../citations/citation-model";
import { useReplyPairLabels } from "../questions/answer-history-context";
import { lookupTaskQuoteSource, type TaskQuoteSourceIndex } from "./task-quote-sources";

export type QuoteReturn =
  | { kind: "quote"; trigger: HTMLButtonElement }
  | { kind: "source"; trigger: HTMLElement; reopen?(): void };

export const TaskQuoteContext = createContext<{
  threadId: string;
  origins: ReadonlyMap<string, TaskStepOrigin>;
  sources: TaskQuoteSourceIndex;
  view(part: MessageReferencePart, back: QuoteReturn): void;
} | null>(null);

export function useTaskQuote(part?: MessageReferencePart | null) {
  const tasks = useContext(TaskQuoteContext);
  if (!tasks || part?.role !== "assistant" || part.thread_id !== tasks.threadId) return null;
  const origin = tasks.origins.get(part.run_id);
  if (!origin) return null;
  return { origin, view: (trigger: HTMLButtonElement) => tasks.view(part, { kind: "quote", trigger }) };
}

export type CitedTaskStep = {
  label: string;
  title: string;
  view(trigger: HTMLElement, reopen?: () => void): void;
};

export type CitedReply = {
  part: MessageReferencePart;
  pairLabel?: string;
  step?: CitedTaskStep;
};

export function useCitedReplies(sources: CitationSource[], answerRunId: string | null | undefined, zh: boolean, pairedRevision?: string) {
  // Only subscribe answers with conversation citations to the quote context. Other
  // responses should remain memoized when a new turn is streaming.
  const tasks = answerRunId && sources.some(item => item.messageReference) ? use(TaskQuoteContext) : null;
  const labels = useReplyPairLabels(pairedRevision, zh);
  return useMemo(() => {
    const replies = new Map<string, CitedReply>();
    if (!tasks || !answerRunId) return replies;
    for (const source of sources) {
      if (source.kind !== "conversation_message" || source.runId !== answerRunId) continue;
      const part = lookupTaskQuoteSource(tasks.sources, source);
      if (!part || part.thread_id !== tasks.threadId) continue;
      const origin = tasks.origins.get(part.run_id);
      const pairLabel = labels?.[part.run_id === pairedRevision ? 1 : 0];
      replies.set(source.eventId, { part, pairLabel, step: origin && {
        label: zh ? `第 ${origin.ordinal + 1} 步` : `Step ${origin.ordinal + 1}`,
        title: origin.title,
        view: (trigger, reopen) => tasks.view(part, { kind: "source", trigger, reopen }),
      } });
    }
    return replies;
  }, [tasks, sources, answerRunId, zh, pairedRevision, labels]);
}
