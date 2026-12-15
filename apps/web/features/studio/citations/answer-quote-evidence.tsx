"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { ArrowUpRight, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useContext, useEffect, useState } from "react";
import { CorrectionSources } from "../approvals/correction-sources";
import { AskAboutQuote } from "../ask-about-quote";
import { messageReferenceHref, type MessageReturnLocation } from "../message-search-location";
import { readAnswerQuote } from "../questions/read-answer-quote";
import type { AnswerQuoteReference } from "./citation-model";
import { QuotedPassage } from "./quoted-passage";
import styles from "./answer-quote-evidence.module.css";

type Props = {
  pointer: AnswerQuoteReference;
  citation?: MessageReturnLocation["citation"];
  zh: boolean;
  closing?: boolean;
  onLeave?(): void;
};

export function AnswerQuoteEvidence({ pointer, citation, zh, closing, onLeave }: Props) {
  const { threadId, runId, inputId } = pointer;
  const turns = useContext(CorrectionSources);
  const [attempt, setAttempt] = useState(0);
  const [quote, setQuote] = useState<MessageReferencePart | null | "loading">("loading");

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      const saved = await readAnswerQuote({ threadId, runId, inputId }, controller.signal);
      if (!controller.signal.aborted) setQuote(saved);
    });
    return () => controller.abort();
  }, [threadId, runId, inputId, attempt]);

  if (quote === "loading") return <p className={styles.status} role="status">
    {zh ? "正在核对引用的原文…" : "Checking the quoted reply…"}
  </p>;

  // If the full conversation is visible, also guard against landing on an
  // unrelated occurrence in this tab. The server checks the persisted source.
  const original = quote && turns.find(turn => turn.runId === quote.run_id);
  if (!quote || (original && [...original.assistantText].slice(quote.start, quote.end).join("") !== quote.excerpt)) {
    return <div role="status" className={styles.status}>
      {zh ? "暂时无法核对这段引用。" : "Couldn’t verify this quote."}
      <button type="button" onClick={() => { setQuote("loading"); setAttempt(n => n + 1); }}>
        <RotateCcw size={14} aria-hidden />{zh ? "重试" : "Retry"}
      </button>
    </div>;
  }

  const date = new Date(quote.created_at);
  return <div className={styles.evidence} data-answer-quote-evidence="">
    <div className={styles.label}>
      <span>{zh ? "此前的 AI 回复" : "Earlier AI reply"}</span>
      {Number.isFinite(date.valueOf()) && <time dateTime={quote.created_at}>
        {date.toLocaleString(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" })}
      </time>}
    </div>
    <div data-quote-excerpt="">
      <QuotedPassage className="citation-excerpt" pointer={quote} text={quote.excerpt} active onLeave={onLeave} />
    </div>
    <footer className="citation-evidence-footer">
      <AskAboutQuote part={quote} onLeave={onLeave} closing={closing} />
      <Link data-view-quoted-reply="" scroll={false} onClick={onLeave}
        href={messageReferenceHref(quote, citation ? { threadId, runId, speaker: "assistant", citation } : pointer)}>
        {zh ? "查看完整回复" : "View full reply"}<ArrowUpRight size={14} aria-hidden />
      </Link>
    </footer>
  </div>;
}
