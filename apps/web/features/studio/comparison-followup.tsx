"use client";

import { Quote, TextSelect } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { ReplyQuoteContext } from "./reply-quote-context";
import { ReplyQuotePicker, replyQuoteLimit } from "./reply-quote-picker";
import { changePassage, type RenderedChange } from "./reply-change-ranges";
import styles from "./comparison-followup.module.css";

type Reply = { runId: string; text: string };
type Selection = { start: number; end: number };

function passage(threadId: string, reply: Reply, range?: Selection) {
  const { start, end } = range ?? { start: 0, end: Array.from(reply.text).length };
  return {
    pointer: { thread_id: threadId, run_id: reply.runId, role: "assistant" as const, start, end },
    expected: range ? Array.from(reply.text).slice(start, end).join("") : reply.text,
  };
}

function fits(text: string) {
  return text.length <= replyQuoteLimit ||
    (text.length <= replyQuoteLimit * 2 && Array.from(text).length <= replyQuoteLimit);
}

export function ComparisonFollowup({ original, revised, closing, onAdded, fromAnswers, change }: {
  original: Reply; revised: Reply; closing: boolean; onAdded(): void; fromAnswers: boolean;
  change?: RenderedChange;
}) {
  const zh = useI18n().locale === "zh";
  const actions = useContext(ReplyQuoteContext);
  const selected = useMemo(() => {
    if (!change) return;
    const left = changePassage(change.before, original.text, replyQuoteLimit);
    const right = changePassage(change.after, revised.text, replyQuoteLimit);
    // A replacement needs two verified passages. Only an actual deletion
    // or insertion may stage a single excerpt.
    if ((!left && change.before.text) || (!right && change.after.text) || (!left && !right)) return;
    return { left, right };
  }, [change, original.text, revised.text]);
  const canQuote = change ? !!selected : fits(original.text) && fits(revised.text);
  const [step, setStep] = useState<"original" | "revised" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<Selection | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const choose = useRef<HTMLButtonElement>(null);

  // Cancel on the first frame of the exit, before the dialog is unmounted.
  useLayoutEffect(() => () => request.current?.abort(), [closing, original.runId, revised.runId]);
  if (!actions) return null;
  const { threadId, add, addBoth } = actions;

  async function verify(one: ReturnType<typeof passage>, two?: ReturnType<typeof passage>) {
    const controller = new AbortController();
    request.current = controller;
    try {
      if (two) await addBoth(one, two, controller.signal);
      else await add(one.pointer, one.expected, controller.signal);
      controller.signal.throwIfAborted();
    } finally {
      controller.abort();
      request.current = null;
    }
  }

  const single = selected && (!selected.left ? "added" : !selected.right ? "removed" : undefined);
  const label = single === "added" ? (zh ? "引用新增段落" : "Quote addition")
    : single === "removed" ? (zh ? "引用删去的段落" : "Quote removal")
    : selected ? (zh ? "引用这两段" : "Quote both passages")
    : zh ? (fromAnswers ? "引用两条回复" : "引用两条回答") : "Quote both replies";
  async function quote() {
    if (request.current || closing || !canQuote) return;
    setError("");
    setPending(true);
    try {
      if (selected?.right && !selected.left) await verify(passage(threadId, revised, selected.right));
      else if (selected?.left && !selected.right) await verify(passage(threadId, original, selected.left));
      else await verify(passage(threadId, original, selected?.left), passage(threadId, revised, selected?.right));
      onAdded();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : zh ? "请重试。" : "Please try again.");
    }
  }

  return <footer className={styles.actions} aria-busy={pending}>
    {error && <p role="alert">{error}</p>}
    {!canQuote && <span>{change ? (zh ? "请手动选取原文" : "Select the original text manually")
      : zh ? "每条回答最多引用 1,200 字" : "Up to 1,200 characters per reply"}</span>}
    <button ref={choose} type="button" aria-haspopup="dialog" disabled={closing || pending}
      className={canQuote ? undefined : styles.primary}
      onClick={() => { first.current = undefined; setError(""); setStep("original"); }}>
      <TextSelect size={16} aria-hidden />{selected && !single ? (zh ? "调整片段" : "Adjust passages") : (zh ? "分别选取片段" : "Select passages")}
    </button>
    {canQuote && <button type="button" className={styles.primary} disabled={closing || pending} onClick={quote}>
      {pending ? <span className={styles.busy} aria-hidden /> : <Quote size={15} aria-hidden />}
      {pending ? (zh ? "核对原文中…" : "Verifying…") : label}
    </button>}
    {step && createPortal(<ReplyQuotePicker key={step} step={step} fromAnswers={fromAnswers}
      initialRange={!single ? (step === "original" ? selected?.left : selected?.right) : undefined}
      text={step === "original" ? original.text : revised.text}
      onAbort={() => request.current?.abort()}
      onConfirm={async range => {
        if (step === "original") first.current = range;
        else if (first.current) await verify(passage(threadId, original, first.current), passage(threadId, revised, range));
        else throw new Error(zh ? "请重新选择第一段原文。" : "Select the first passage again.");
      }}
      onFinish={added => {
        if (added && step === "original") { setStep("revised"); return; }
        setStep(null);
        if (added) onAdded();
        else choose.current?.focus({ preventScroll: true });
      }} />, document.body)}
  </footer>;
}
