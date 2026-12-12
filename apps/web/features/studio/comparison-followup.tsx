"use client";

import { Quote, TextSelect } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { ReplyQuoteContext } from "./reply-quote-context";
import { ReplyQuotePicker, replyQuoteLimit } from "./reply-quote-picker";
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

export function ComparisonFollowup({ original, revised, closing, onAdded, fromAnswers }: {
  original: Reply; revised: Reply; closing: boolean; onAdded(): void; fromAnswers: boolean;
}) {
  const zh = useI18n().locale === "zh";
  const actions = useContext(ReplyQuoteContext);
  const canQuoteBoth = fits(original.text) && fits(revised.text);
  const [step, setStep] = useState<"original" | "revised" | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const first = useRef<Selection | undefined>(undefined);
  const request = useRef<AbortController | null>(null);
  const choose = useRef<HTMLButtonElement>(null);

  // Cancel on the first frame of the exit, before the dialog is unmounted.
  useLayoutEffect(() => () => request.current?.abort(), [closing, original.runId, revised.runId]);
  if (!actions) return null;
  const { threadId, addBoth } = actions;

  async function verify(left?: Selection, right?: Selection) {
    const controller = new AbortController();
    request.current = controller;
    try {
      await addBoth(passage(threadId, original, left), passage(threadId, revised, right), controller.signal);
      controller.signal.throwIfAborted();
    } finally {
      controller.abort();
      request.current = null;
    }
  }

  async function quoteBoth() {
    if (request.current || closing) return;
    setError("");
    setPending(true);
    try {
      await verify();
      onAdded();
    } catch (reason) {
      setPending(false);
      setError(reason instanceof Error ? reason.message : zh ? "请重试。" : "Please try again.");
    }
  }

  return <footer className={styles.actions} aria-busy={pending}>
    {error && <p role="alert">{error}</p>}
    {!canQuoteBoth && <span>{zh ? "每条回答最多引用 1,200 字" : "Up to 1,200 characters per reply"}</span>}
    <button ref={choose} type="button" aria-haspopup="dialog" disabled={closing || pending}
      className={canQuoteBoth ? undefined : styles.primary}
      onClick={() => { first.current = undefined; setError(""); setStep("original"); }}>
      <TextSelect size={16} aria-hidden />{zh ? "分别选取片段" : "Select passages"}
    </button>
    {canQuoteBoth && <button type="button" className={styles.primary} disabled={closing || pending} onClick={quoteBoth}>
      {pending ? <span className={styles.busy} aria-hidden /> : <Quote size={15} aria-hidden />}
      {pending ? (zh ? "核对原文中…" : "Verifying…") : zh ? (fromAnswers ? "引用两条回复" : "引用两条回答") : "Quote both replies"}
    </button>}
    {step && createPortal(<ReplyQuotePicker key={step} step={step} fromAnswers={fromAnswers}
      text={step === "original" ? original.text : revised.text}
      onAbort={() => request.current?.abort()}
      onConfirm={async range => {
        if (step === "original") first.current = range;
        else await verify(first.current, range);
      }}
      onFinish={added => {
        if (added && step === "original") { setStep("revised"); return; }
        setStep(null);
        if (added) onAdded();
        else choose.current?.focus({ preventScroll: true });
      }} />, document.body)}
  </footer>;
}
