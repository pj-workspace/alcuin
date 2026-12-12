"use client";

import type { MessageCorrectionHit, MessageReferencePart, MessageReferencePointer } from "@alcuin/contracts";
import { MessageSquarePlus } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { collectCitationSources } from "./citations/citation-model";
import { suggestedQuote, type ReplyCorrectionRecord } from "./reply-correction-history";
import { ReplyQuoteContext } from "./reply-quote-context";
import { ReplyQuotePicker, replyQuoteLimit } from "./reply-quote-picker";

export type SentQuote = { part: MessageReferencePart; destination: string; leave?(): void };

export function QuoteUpdatedReply({ sent, record, hit, onClose }: {
  sent: SentQuote; record: ReplyCorrectionRecord; hit?: MessageCorrectionHit; onClose(): void;
}) {
  const zh = useI18n().locale === "zh";
  const composer = useContext(ReplyQuoteContext);
  const { part, destination } = sent;
  const { runId, assistantText, events } = record.revised;
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const request = useRef<AbortController | null>(null);
  const added = useRef<MessageReferencePointer | null>(null);
  const sources = useMemo(() => trigger
    ? collectCitationSources(events.filter(event => event.run_id === runId)) : [], [trigger, events, runId]);
  useLayoutEffect(() => () => request.current?.abort(), [composer, part, hit, runId, assistantText]);
  if (!composer || composer.threadId !== destination || !runId ||
    record.revised.replyCorrectionRunId !== part.run_id || record.reference.thread_id !== part.thread_id ||
    (hit ? hit.run_id !== runId : destination !== part.thread_id)) return null;

  return <>
    <button type="button" aria-haspopup="dialog" data-choosing={!!trigger || undefined}
      onClick={event => setTrigger(event.currentTarget)}>
      <MessageSquarePlus size={15} aria-hidden />{zh ? "引用新回答" : "Quote new reply"}
    </button>
    {trigger && createPortal(<ReplyQuotePicker updatedReply text={assistantText} sources={sources}
      initialRange={suggestedQuote(record, part) ?? { start: 0, end: 0 }}
      onAbort={() => request.current?.abort()}
      onConfirm={async ({ start, end }) => {
        const points = Array.from(assistantText);
        const expected = points.slice(start, end).join("");
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > points.length ||
            end - start > replyQuoteLimit || !expected.trim()) {
          throw new Error(zh ? "请重新选择原文。" : "Select the original text again.");
        }
        const pointer = { thread_id: part.thread_id, run_id: runId, role: "assistant" as const, start, end };
        const controller = new AbortController();
        request.current = controller;
        if (hit) await composer.addCorrection({ pointer, expected }, { original: part, hit }, controller.signal);
        else await composer.add(pointer, expected, controller.signal);
        controller.signal.throwIfAborted();
        added.current = pointer;
      }}
      onFinish={success => {
        if (success && added.current) {
          flushSync(onClose);
          sent.leave?.();
          composer.focusComposer(added.current);
        } else {
          flushSync(() => setTrigger(null));
          trigger.focus({ preventScroll: true });
        }
      }} />, document.body)}
  </>;
}
