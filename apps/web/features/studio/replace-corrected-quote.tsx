"use client";

import { ArrowRightLeft } from "lucide-react";
import type { MessageCorrectionHit } from "@alcuin/contracts";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { collectCitationSources } from "./citations/citation-model";
import { composerDrafts, draftThreadId, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { canCorrectReply } from "./reply-correction-preview";
import { suggestedQuote, type ReplyCorrectionRecord } from "./reply-correction-history";
import { ReplyQuotePicker, replyQuoteLimit } from "./reply-quote-picker";

export type CorrectionDraft = {
  draftKey: string;
  item: DraftMessageReference;
  onReplaced: (focusKey: string) => void;
};

type Props = { draft: CorrectionDraft; record: ReplyCorrectionRecord; external?: MessageCorrectionHit; onReplaced: (focusKey: string) => void };

export function ReplaceCorrectedQuote({ draft, record, external, onReplaced }: Props) {
  const zh = useI18n().locale === "zh";
  const { draftKey, item } = draft;
  const { revised } = record;
  const { runId, assistantText, events } = revised;
  const { thread_id, run_id, role } = item.pointer;
  const [choice, setChoice] = useState<{
    trigger: HTMLButtonElement; draftKey: string; item: DraftMessageReference; runId: string | null; assistantText: string;
  } | null>(null);
  const trigger = choice?.draftKey === draftKey && choice.item === item && choice.runId === runId &&
    choice.assistantText === assistantText ? choice.trigger : null;
  const request = useRef<AbortController | null>(null);
  const sources = useMemo(() => trigger
    ? collectCitationSources(events.filter(event => event.run_id === runId)) : [], [trigger, events, runId]);
  const available = !!item.snapshot && role === "assistant" && record.reference.thread_id === thread_id &&
    (external ? external.run_id === runId : draftThreadId(draftKey) === thread_id) &&
    canCorrectReply(revised) && revised.replyCorrectionRunId === run_id && !!runId && runId !== run_id;
  useLayoutEffect(() => () => request.current?.abort(), [available, draftKey, item, runId, assistantText]);
  if (!available) return null;

  async function confirm({ start, end }: { start: number; end: number }) {
    const invalid = zh ? "无法核对这段原文，请重新选取。" : "Couldn’t verify this passage. Select it again.";
    const points = Array.from(assistantText);
    if (!runId || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
        end > points.length || end <= start || end - start > replyQuoteLimit) throw new Error(invalid);
    const expected = points.slice(start, end).join("");
    if (!expected.trim()) throw new Error(invalid);
    const pointer = { thread_id, role, run_id: runId, start, end };
    const key = messagePointerKey(pointer);
    function checkDraft() {
      const { messages } = composerDrafts.read(draftKey);
      if (!messages.includes(item)) throw new Error(zh ? "草稿引用已变化，请重新打开。" : "The draft quote changed. Reopen it.");
      if (messages.some(row => messagePointerKey(row.pointer) === key)) {
        throw new Error(zh ? "草稿中已有这段引用，请选择其他片段。" : "This passage is already quoted. Select another passage.");
      }
    }
    checkDraft();
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    // The source conversation can change in a different tab while the picker is open.
    const [part, lookup] = await Promise.all([
      alcuinApi.previewMessageReference(pointer, signal).catch(() => null),
      external ? alcuinApi.listMessageCorrections(item.pointer, signal).catch(() => null) : null,
    ]);
    if (!part || signal.aborted || (external && !lookup)) throw new Error(zh ? "原文核对未完成，可以重试。" : "Couldn’t verify the passage. Try again.");
    if (messagePointerKey(part) !== key || part.excerpt !== expected || part.type !== "message_reference" ||
        typeof part.thread_title !== "string" || !Number.isFinite(Date.parse(part.created_at))) throw new Error(invalid);
    checkDraft();
    if (!composerDrafts.replaceMessage(draftKey, item, part, external && lookup ? { lookup, hit: external } : "correction")) {
      throw new Error(zh ? "无法更新草稿，原引用已保留。" : "Couldn’t update the draft. The original quote was kept.");
    }
    // Publishing the new row may immediately unmount the picker and its close timer.
    onReplaced(key);
  }

  return <>
    <button type="button" aria-haspopup="dialog" data-choosing={!!trigger || undefined}
      onClick={event => setChoice({ trigger: event.currentTarget, draftKey, item, runId, assistantText })}>
      <ArrowRightLeft size={15} aria-hidden />{zh ? "换用新回答" : "Use new reply"}
    </button>
    {trigger && createPortal(<ReplyQuotePicker replace text={assistantText} sources={sources}
      initialRange={suggestedQuote(record, item.snapshot!) ?? { start: 0, end: 0 }}
      onAbort={() => request.current?.abort()} onConfirm={confirm}
      onFinish={added => {
        flushSync(() => setChoice(null));
        if (!added) trigger.focus({ preventScroll: true });
      }} />, document.body)}
  </>;
}
