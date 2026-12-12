"use client";

import type { MessageReferencePointer } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { createContext, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { composerDrafts, messagePointerKey } from "./composer-draft-store";

type Quote = { pointer: MessageReferencePointer; expected: string };

interface ReplyQuoteActions {
  addBoth(original: Quote, revised: Quote, signal: AbortSignal): Promise<void>;
  threadId: string;
  add(pointer: MessageReferencePointer, expected: string, signal: AbortSignal): Promise<void>;
  focusComposer(): void;
}

export const ReplyQuoteContext = createContext<ReplyQuoteActions | null>(null);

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
    async function verifyAndStage(quotes: Quote[], signal: AbortSignal) {
      const scope = active.current;
      if (scope?.draftKey !== draftKey || scope.threadId !== threadId || signal.aborted ||
          quotes.some(({ pointer }) => pointer.thread_id !== threadId || pointer.role !== "assistant")) {
        throw new Error(unavailable);
      }
      const request = AbortSignal.any([scope.controller.signal, signal, AbortSignal.timeout(12_000)]);
      const parts = await Promise.all(quotes.map(async ({ pointer, expected }) => {
        let part;
        try {
          part = await alcuinApi.previewMessageReference(pointer, request);
        } catch (error) {
          if (error instanceof AlcuinApiError && [403, 404, 409, 422].includes(error.status)) throw new Error(unavailable);
          throw new Error(zh ? "原文核对未完成，可以重试。" : "Couldn’t verify the passage. Try again.");
        }
        if (messagePointerKey(pointer) !== messagePointerKey(part) || part.excerpt !== expected) throw new Error(unavailable);
        return part;
      }));
      if (request.aborted || scope !== active.current) throw new Error(unavailable);
      const result = composerDrafts.stageVerifiedMessages(draftKey, parts);
      if (result === "full") throw new Error(zh ? "草稿最多引用 4 个消息片段，请先移除部分引用。" : "A draft can hold four message excerpts. Remove some before adding more.");
      if (result === "invalid") throw new Error(unavailable);
    }
    return {
      threadId,
      add: (pointer, expected, signal) => verifyAndStage([{ pointer, expected }], signal),
      addBoth: (original, revised, signal) => verifyAndStage([original, revised], signal),
      focusComposer() { if (active.current?.draftKey === draftKey && active.current.threadId === threadId) input.current?.focus(); },
    };
  }, [draftKey, threadId, input, locale]);
}
