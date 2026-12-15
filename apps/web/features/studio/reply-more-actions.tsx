"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { Ellipsis, History } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { ReadAloud } from "./media/read-aloud";
import { ReplyQuoteAction, selectedSourceRange } from "./reply-quote-action";
import { ReplyQuoteContext } from "./reply-quote-context";
import { BranchNavigationContext, ReplyBranchAction } from "./reply-branch-action";
import { ReplyRetryModel } from "./reply-retry-model";
import { ReplyModelDetails } from "./reply-model-details";
import { ReplyActivityContext } from "./activity/reply-activity-context";
import { ReplySaveAction } from "./reply-save-action";
import styles from "./reply-more-actions.module.css";

export function ReplyMoreActions({ runId, threadId, text, speech, saveThreadId, incomplete, branchable, events, receiptThreadId }: {
  runId: string; threadId?: string | null; text: string; speech: boolean;
  saveThreadId?: string | null; incomplete: boolean; branchable: boolean; events: ExecutionEvent[]; receiptThreadId?: string | null;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const quote = useContext(ReplyQuoteContext);
  const activity = useContext(ReplyActivityContext);
  const canBranch = !!useContext(BranchNavigationContext) && !!threadId && branchable;
  const canQuote = !!threadId && quote?.threadId === threadId;
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const selection = useRef<ReturnType<typeof selectedSourceRange>>(undefined);
  const id = useId();

  function closeAndFocus() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  // Keep the actions in the turn's DOM for focus, selection and nested dialogs.
  // The top layer prevents clipping by the scrollable conversation.
  useLayoutEffect(() => {
    const button = trigger.current;
    const menu = panel.current;
    if (!open || !button || !menu || !menu.showPopover) return;
    menu.showPopover();
    const viewport = window.visualViewport;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const left = viewport?.offsetLeft ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const right = left + (viewport?.width ?? window.innerWidth);
      const above = rect.top - top - 18;
      const below = bottom - rect.bottom - 18;
      // Keep the submenu on the same side even when its content is shorter.
      const up = above > below;
      menu.style.maxHeight = Math.max(0, up ? above : below) + "px";
      menu.style.left = Math.max(left + 12, Math.min(rect.left, right - 12 - menu.offsetWidth)) + "px";
      menu.style.top = (up ? rect.top - 6 - menu.offsetHeight : rect.bottom + 6) + "px";
      menu.dataset.side = up ? "above" : "below";
    };
    place();
    const resize = new ResizeObserver(place);
    resize.observe(menu);
    resize.observe(button);
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && !menu.querySelector("dialog[open]")) setOpen(false);
    });
    visibility.observe(button);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    viewport?.addEventListener("resize", place);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      viewport?.removeEventListener("resize", place);
      if (menu.matches(":popover-open")) menu.hidePopover();
    };
  }, [open]);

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
      if (!open || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key) || !panel.current ||
          (e.target instanceof Element && e.target.closest("dialog"))) return;
      const buttons = Array.from(panel.current.querySelectorAll<HTMLButtonElement>("button:enabled")).filter(item => item.getClientRects().length);
      if (!buttons.length) return;
      e.preventDefault();
      const index = buttons.findIndex(item => item === document.activeElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 :
        e.key === "ArrowDown" ? (index + 1) % buttons.length : (index <= 0 ? buttons.length : index) - 1;
      buttons[next]?.focus();
    }}>
      <button type="button" ref={trigger} data-reply-more-trigger aria-controls={id} aria-expanded={open}
        onPointerDown={e => { selection.current = selectedSourceRange(e.currentTarget, text); }}
        onClick={() => setOpen(!open)}>
        <Ellipsis size={16} aria-hidden />{zh ? "更多" : "More"}
      </button>
      <div ref={panel} popover="manual" id={id} hidden={!open} className={styles.options} role="group" aria-label={zh ? "更多回复操作" : "More reply actions"}>
        {open && receiptThreadId && <ReplyRetryModel threadId={receiptThreadId} runId={runId} events={events} />}
        {canBranch && threadId && <ReplyBranchAction threadId={threadId} runId={runId} />}
        {canQuote && <ReplyQuoteAction correctionTrigger={incomplete ? undefined : trigger} threadId={threadId} runId={runId} text={text}
          savedRangeRef={selection} onOpen={() => { selection.current = undefined; setOpen(false); }} onReturnFocus={closeAndFocus} />}
        {canQuote && !incomplete && <ReplyQuoteAction save threadId={threadId} runId={runId} text={text}
          savedRangeRef={selection} onOpen={() => { selection.current = undefined; setOpen(false); }} onReturnFocus={closeAndFocus} />}
        {open && saveThreadId && <ReplySaveAction key={JSON.stringify([saveThreadId, runId, locale])}
          threadId={saveThreadId} runId={runId} locale={locale} incomplete={incomplete} />}
        {speechButton}
        {activity && receiptThreadId === activity.threadId && <button type="button" aria-controls="canvas-panel-trace"
          onClick={() => { closeAndFocus(); activity.open(runId); }}>
          <History size={16} aria-hidden />{zh ? "查看执行过程" : "View activity"}
        </button>}
        {open && receiptThreadId && <ReplyModelDetails key={JSON.stringify([receiptThreadId, runId])} threadId={receiptThreadId} runId={runId} events={events} />}
      </div>
    </div>;
  }
  return speech ? <ReadAloud runId={runId} renderActions={actions} onActivate={closeAndFocus}/> : actions();
}
