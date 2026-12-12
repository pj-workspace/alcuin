"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { Check, LoaderCircle, MessageSquarePlus } from "lucide-react";
import { useContext, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, messagePointer, messagePointerKey } from "./composer-draft-store";
import { ReplyQuoteContext } from "./reply-quote-context";
import styles from "./ask-about-quote.module.css";

type Props = { part: MessageReferencePart; onLeave?(): void; closing?: boolean };

export function AskAboutQuote(props: Props) {
  const context = useContext(ReplyQuoteContext);
  const { part } = props;
  if (!context || part.role !== "assistant" || context.threadId !== part.thread_id) return null;
  return <QuoteButton key={messagePointerKey(part) + part.excerpt} {...props} context={context} />;
}

function QuoteButton({ part, onLeave, closing, context }: Props & {
  context: NonNullable<React.ContextType<typeof ReplyQuoteContext>>;
}) {
  const zh = useI18n().locale === "zh";
  const added = useSyncExternalStore(composerDrafts.subscribe, () => context.has(part, part.excerpt), () => false);
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Collapsing the row or leaving the source cancels verification before the draft can change.
  useLayoutEffect(() => () => { request.current?.abort(); }, [closing]);

  async function ask() {
    if (closing || busy || request.current) return;
    if (!added) {
      const controller = new AbortController();
      request.current = controller;
      setBusy(true);
      setError("");
      try {
        await context.add(messagePointer(part), part.excerpt, controller.signal);
        if (controller.signal.aborted) return;
      } catch (reason) {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message :
          (zh ? "未能核对原文，请重试。" : "Couldn’t verify the excerpt. Try again."));
        return;
      } finally {
        request.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    onLeave?.();
    context.focusComposer(part);
  }
  return <>
    <button className={styles.ask} type="button" aria-busy={busy} aria-disabled={busy}
      data-added={added || undefined} onClick={ask}>
      {busy ? <LoaderCircle size={15} aria-hidden /> : added ? <Check size={15} aria-hidden /> : <MessageSquarePlus size={15} aria-hidden />}
      {busy ? (zh ? "核对原文…" : "Checking…") : added ? (zh ? "已加入提问" : "Added to question") :
        (zh ? "就这段追问" : "Ask about this excerpt")}
    </button>
    {error && !added && <small role="alert" className={styles.error}>{error}</small>}
  </>;
}
