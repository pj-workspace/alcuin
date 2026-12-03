"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { Ellipsis } from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { ReadAloud } from "./media/read-aloud";
import { ReplyQuoteAction, selectedSourceRange } from "./reply-quote-action";
import { ReplyQuoteContext } from "./reply-quote-context";
import { BranchNavigationContext, ReplyBranchAction } from "./reply-branch-action";
import { ReplyModelDetails } from "./reply-model-details";
import { ReplySaveAction } from "./reply-save-action";
import styles from "./reply-more-actions.module.css";

export function ReplyMoreActions({ runId, threadId, text, speech, saveThreadId, incomplete, branchable, events, receiptThreadId }: {
  runId: string; threadId?: string | null; text: string; speech: boolean;
  saveThreadId?: string | null; incomplete: boolean; branchable: boolean; events: ExecutionEvent[]; receiptThreadId?: string | null;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const quote = useContext(ReplyQuoteContext);
  const canBranch = !!useContext(BranchNavigationContext) && !!threadId && branchable;
  const canQuote = !!threadId && quote?.threadId === threadId;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const selection = useRef<ReturnType<typeof selectedSourceRange>>(undefined);
  const id = useId();

  function closeAndFocus() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);

  function actions(speechButton?: ReactNode): ReactNode {
    if (!canBranch && !canQuote && !speechButton && !saveThreadId && !receiptThreadId) return null;
    return <div ref={root} className={styles.more} onKeyDown={e => {
      if (open && e.key === "Escape") { e.preventDefault(); closeAndFocus(); }
    }}>
      <button type="button" ref={trigger} aria-controls={id} aria-expanded={open}
        onPointerDown={e => { selection.current = selectedSourceRange(e.currentTarget, text); }}
        onClick={() => setOpen(!open)}>
        <Ellipsis size={16} aria-hidden />{zh ? "更多" : "More"}
      </button>
      <div id={id} hidden={!open} className={styles.options} role="group" aria-label={zh ? "更多回复操作" : "More reply actions"}>
        {canBranch && threadId && <ReplyBranchAction threadId={threadId} runId={runId} />}
        {canQuote && <ReplyQuoteAction threadId={threadId} runId={runId} text={text}
          savedRangeRef={selection} onOpen={() => { selection.current = undefined; setOpen(false); }} onCancel={closeAndFocus} />}
        {open && saveThreadId && <ReplySaveAction key={JSON.stringify([saveThreadId, runId, locale])}
          threadId={saveThreadId} runId={runId} locale={locale} incomplete={incomplete} />}
        {speechButton}
        {open && receiptThreadId && <ReplyModelDetails key={JSON.stringify([receiptThreadId, runId])} threadId={receiptThreadId} runId={runId} events={events} />}
      </div>
    </div>;
  }
  return speech ? <ReadAloud runId={runId} renderActions={actions} onActivate={closeAndFocus}/> : actions();
}
