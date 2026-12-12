"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { useEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { AnswerPassage } from "./answer-passage";
import { type QuestionDraftScope, validAnswerPassage } from "./question-draft";

// The event carries only a flag. Read the saved quote as the answer comes
// into view, independently of the user's now-expired draft and SSE stream.
export function AnswerReplyReceipt({ scope }: { scope: QuestionDraftScope }) {
  const zh = useI18n().locale === "zh";
  const placeholder = useRef<HTMLDivElement>(null);
  const [part, setPart] = useState<MessageReferencePart | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = placeholder.current;
    if (!node || failed || part) return;
    const controller = new AbortController();
    let observer: IntersectionObserver | undefined;
    async function load() {
      observer?.disconnect();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      const saved = await alcuinApi.getAnswerReplyReference(scope.runId, scope.inputId, signal).catch(() => null);
      if (controller.signal.aborted) return;
      if (saved && validAnswerPassage(scope, saved)) setPart(saved);
      else setFailed(true);
    }
    if (window.IntersectionObserver) {
      observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) void load();
      }, { rootMargin: "240px 0px" });
      observer.observe(node);
    } else void load();
    return () => { controller.abort(); observer?.disconnect(); };
  }, [scope, part, failed]);
  if (part) return <AnswerPassage part={part} question={scope} stepLabel={zh ? "回答时引用的上文" : "Quoted in your answer"} />;
  return <div className="question-quote-status" role="status" ref={placeholder}>
    {failed ? <>
      {zh ? "暂时无法读取引用。" : "Couldn’t load the quote."}
      <button type="button" onClick={() => setFailed(false)}>{zh ? "重试" : "Retry"}</button>
    </> : zh ? "正在读取引用…" : "Loading quote…"}
  </div>;
}
