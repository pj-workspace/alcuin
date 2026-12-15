"use client";

import { Bookmark, Quote } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";

import { useI18n } from "@/shared/lib/i18n";
import { markdownSourceRange } from "@/shared/lib/markdown-dom-range";
import { answerQuoteLabel, ReplyQuoteSources, useQuoteDestination } from "./reply-quote-context";
import { ReplyCorrectionContext } from "./reply-correction";
import { ReplyQuotePicker, replyQuoteLimit } from "./reply-quote-picker";
import { savePassage, SavedPassageNotice } from "./save-passage-action";
import styles from "./reply-quote-action.module.css";

type QuoteRange = { start: number; end: number };

export function selectedSourceRange(trigger: HTMLButtonElement, text: string): QuoteRange | undefined {
  const root = trigger.closest(".citation-response")?.querySelector(":scope > :is(.markdown-answer, .markdown-artifact)");
  const selection = trigger.ownerDocument.getSelection();
  if (!root || !selection || selection.rangeCount !== 1 || selection.isCollapsed) return;
  const chosen = selection.getRangeAt(0);
  if (!root.contains(chosen.startContainer) && !root.contains(chosen.endContainer) && !chosen.intersectsNode(root)) return;
  return replySelectionRange(root, text, chosen);
}

export function replySelectionRange(root: Element, text: string, chosen: Range): QuoteRange {
  const reselect = { start: 0, end: 0 };
  const node = chosen.commonAncestorContainer;
  const block = (node instanceof Element ? node : node.parentElement)?.closest("[data-source-start][data-source-end]");
  if (!block || !root.contains(block)) return reselect;
  const exact = markdownSourceRange(block, text, chosen);
  if (!exact) return reselect;
  const raw = text.slice(exact.start, exact.end);
  const length = [...raw].length;
  if (!raw.trim() || length > replyQuoteLimit || /[\uD800-\uDBFF]$/u.test(raw) || /^[\uDC00-\uDFFF]/u.test(raw)) return reselect;
  const start = [...text.slice(0, exact.start)].length;
  return { start, end: start + length };
}

type ActionProps = {
  threadId: string; runId: string; text: string; taskStep?: string;
  save?: boolean;
  defaultRange?: QuoteRange;
  correctionTrigger?: RefObject<HTMLButtonElement | null>;
  savedRangeRef?: RefObject<QuoteRange | undefined>;
  onOpen?(): void; onReturnFocus?(): void;
};

export function ReplyQuoteAction(props: ActionProps) {
  const context = useQuoteDestination();
  if (!context || context.threadId !== props.threadId || (props.save && "mode" in context)) return null;
  return <AvailableQuoteAction key={"mode" in context ? "answer" : "composer"} {...props} context={context} />;
}

function AvailableQuoteAction({ text, runId, threadId, context, save, taskStep, correctionTrigger, defaultRange, savedRangeRef, onOpen, onReturnFocus }: ActionProps & {
  context: NonNullable<ReturnType<typeof useQuoteDestination>>;
}) {
  const { locale } = useI18n();
  const answer = "mode" in context ? context.mode : undefined;
  const label = save ? (locale === "zh" ? "收藏片段" : "Save passage")
    : answer ? answerQuoteLabel(answer, locale === "zh")
    : taskStep ? (locale === "zh" ? "引用追问" : "Quote and ask")
    : (locale === "zh" ? "引用回复" : "Quote reply");
  const Icon = save ? Bookmark : Quote;
  const [saved, setSaved] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const pointerRange = useRef<QuoteRange | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const correction = useContext(ReplyCorrectionContext);
  const sources = useContext(ReplyQuoteSources);
  const [picker, setPicker] = useState<{ initialRange?: QuoteRange; sources: typeof sources } | null>(null);

  useLayoutEffect(() => () => { request.current?.abort(); }, [threadId, runId, text]);

  function finish(added: boolean) {
    flushSync(() => setPicker(null));
    if (save) {
      setSaved(added);
      onReturnFocus?.();
      return;
    }
    if (added) {
      if ("mode" in context) context.returnToAnswer();
      else context.focusComposer();
    }
    else if (taskStep) trigger.current?.focus({ preventScroll: true });
    else onReturnFocus?.();
  }

  function selectedText({ start, end }: QuoteRange) {
    const points = [...text];
    const expected = points.slice(start, end).join("");
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > points.length
      || end <= start || end - start > replyQuoteLimit || !expected.trim()) {
      throw new Error(locale === "zh" ? "请重新选择原文。" : "Select the original text again.");
    }

    return expected;
  }

  function correct(range: QuoteRange) {
    const button = correctionTrigger?.current;
    if (!button || !correction?.canCorrect(runId)) return;
    const excerpt = selectedText(range);
    flushSync(() => setPicker(null));
    window.getSelection()?.removeAllRanges();
    correction.open({ runId, ...range, excerpt }, button);
  }

  async function confirm({ start, end }: QuoteRange) {
    const expected = selectedText({ start, end });
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const pointer = { thread_id: threadId, run_id: runId, role: "assistant" as const, start, end };
    if (save) await savePassage(pointer, expected, controller.signal, locale === "zh");
    else await context.add(pointer, expected, controller.signal);
    controller.signal.throwIfAborted();
  }

  return <>
    <button ref={trigger} data-reply-quote-trigger={save ? undefined : true} className={styles.quote} type="button" aria-label={label} title={label} aria-haspopup="dialog"
      onPointerDown={event => { pointerRange.current = selectedSourceRange(event.currentTarget, text); }}
      onClick={event => {
        const initialRange = event.detail ? pointerRange.current : selectedSourceRange(event.currentTarget, text);
        pointerRange.current = undefined;
        // Freeze the number labels while selecting, even if citation history finishes loading.
        setPicker({ initialRange: initialRange ?? savedRangeRef?.current ?? defaultRange,
          sources: sources.filter(source => source.runId === runId) });
        onOpen?.();
      }}>
      <Icon size={16} aria-hidden /><span>{label}</span>
    </button>
    {saved && <SavedPassageNotice setSaved={setSaved} />}
    {picker && createPortal(<ReplyQuotePicker save={save} text={text} taskStep={taskStep} answer={answer} {...picker}
      onCorrect={correctionTrigger && !answer && !taskStep && !save && correction?.canCorrect(runId) ? correct : undefined}
      onAbort={() => request.current?.abort()} onFinish={finish} onConfirm={confirm} />, document.body)}
  </>;
}
