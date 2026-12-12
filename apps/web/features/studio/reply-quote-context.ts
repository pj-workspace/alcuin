"use client";

import type { MessageCorrectionHit, MessageReferencePart, MessageReferencePointer } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { composerDrafts, messagePointerKey } from "./composer-draft-store";
import { verifiedCorrectionQuote } from "./cross-chat-correction";
import type { CitationSource } from "./citations/citation-model";

type Quote = { pointer: MessageReferencePointer; expected: string };
type Correction = { original: MessageReferencePart; hit: MessageCorrectionHit };

interface ReplyQuoteActions {
  has(pointer: MessageReferencePointer, expected: string): boolean;
  addBoth(original: Quote, revised: Quote, signal: AbortSignal): Promise<void>;
  addCorrection(quote: Quote, correction: Correction, signal: AbortSignal): Promise<void>;
  threadId: string;
  add(pointer: MessageReferencePointer, expected: string, signal: AbortSignal): Promise<void>;
  focusComposer(pointer?: MessageReferencePointer): void;
}

export const ReplyQuoteContext = createContext<ReplyQuoteActions | null>(null);
export const ReplyQuoteSources = createContext<CitationSource[]>([]);

// A question owns its own draft. Only the two single-passage controls can target it.
export type AnswerQuoteTarget = Pick<ReplyQuoteActions, "threadId" | "add"> & {
  mode: "attach" | "replace";
  returnToAnswer(): void;
};
export const AnswerQuoteContext = createContext<AnswerQuoteTarget | null>(null);
export function useQuoteDestination() {
  const composer = useContext(ReplyQuoteContext);
  const answer = useContext(AnswerQuoteContext);
  return answer ?? composer;
}

export function answerQuoteLabel(mode: AnswerQuoteTarget["mode"], zh: boolean) {
  return mode === "replace" ? (zh ? "替换引用" : "Replace quote") : (zh ? "引用到回答" : "Quote in answer");
}

export function useReplyQuoteActions(
  draftKey: string, threadId: string | null, locale: "en" | "zh", input: RefObject<HTMLTextAreaElement | null>,
) {
  const active = useRef<{ draftKey: string; threadId: string; controller: AbortController } | null>(null);
  useLayoutEffect(() => {
    if (!threadId) return;
    const scope = { draftKey, threadId, controller: new AbortController() };
    active.current = scope;
    return () => {
      scope.controller.abort();
      active.current = null;
    };
  }, [draftKey, threadId]);

  return useMemo<ReplyQuoteActions | null>(() => {
    if (!threadId) return null;
    const zh = locale === "zh";
    const unavailable = zh ? "无法核对这段原文，请重新打开回复或选择其他段落。" : "This passage could not be verified. Reopen the reply or select another passage.";
    async function verifyAndStage(quotes: Quote[], signal: AbortSignal, correction?: Correction) {
      const scope = active.current;
      const sourceThread = correction ? correction.original.thread_id : threadId;
      if (scope?.draftKey !== draftKey || scope.threadId !== threadId || signal.aborted ||
          (correction && (quotes.length !== 1 || quotes[0]?.pointer.run_id !== correction.hit.run_id)) ||
          quotes.some(({ pointer }) => pointer.thread_id !== sourceThread || pointer.role !== "assistant")) {
        throw new Error(unavailable);
      }
      const request = AbortSignal.any([scope.controller.signal, signal, AbortSignal.timeout(12_000)]);
      const parts = await Promise.all(quotes.map(async ({ pointer, expected }) => {
        let part, lookup;
        try {
          [part, lookup] = await Promise.all([
            alcuinApi.previewMessageReference(pointer, request),
            correction ? alcuinApi.listMessageCorrections(correction.original, request) : undefined,
          ]);
        } catch (error) {
          if (error instanceof AlcuinApiError && [403, 404, 409, 422].includes(error.status)) throw new Error(unavailable);
          throw new Error(zh ? "原文核对未完成，可以重试。" : "Couldn’t verify the passage. Try again.");
        }
        if (!part || messagePointerKey(pointer) !== messagePointerKey(part) || part.excerpt !== expected ||
            (correction && (!lookup || !verifiedCorrectionQuote(correction.original, lookup, correction.hit, part)))) {
          throw new Error(unavailable);
        }
        return part;
      }));
      if (request.aborted || scope !== active.current) throw new Error(unavailable);
      const result = composerDrafts.stageVerifiedMessages(draftKey, parts);
      if (result === "full") throw new Error(zh ? "草稿最多引用 4 个消息片段，请先移除部分引用。" : "A draft can hold four message excerpts. Remove some before adding more.");
      if (result === "invalid") throw new Error(unavailable);
    }
    return {
      threadId,
      has(pointer, expected) {
        const key = messagePointerKey(pointer);
        return composerDrafts.read(draftKey).messages.some(item =>
          item.snapshot?.excerpt === expected && messagePointerKey(item.pointer) === key);
      },
      add: (pointer, expected, signal) => verifyAndStage([{ pointer, expected }], signal),
      addCorrection: (quote, correction, signal) => verifyAndStage([quote], signal, correction),
      addBoth: (original, revised, signal) => verifyAndStage([original, revised], signal),
      focusComposer(pointer) {
        const scope = active.current;
        if (scope?.draftKey !== draftKey || scope.threadId !== threadId) return;
        input.current?.focus();
        if (!pointer) return;
        // The draft may have several rows in a short, independently scrolling tray.
        requestAnimationFrame(() => {
          if (active.current !== scope) return;
          const tray = input.current?.closest(".composer-wrap")?.querySelector<HTMLElement>("section[data-draft-key]");
          if (tray?.dataset.draftKey !== draftKey) return;
          const row = tray.querySelector(`[data-review-key="${CSS.escape(messagePointerKey(pointer))}"]`)?.closest("details");
          if (!row) return;
          row.querySelector("summary")?.scrollIntoView({ block: "nearest", behavior: "instant" });
          if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            row.animate([{ backgroundColor: "var(--ultramarine-soft)" }, { backgroundColor: "transparent" }],
              { duration: 480, easing: "ease-out" });
          }
        });
      },
    };
  }, [draftKey, threadId, input, locale]);
}
