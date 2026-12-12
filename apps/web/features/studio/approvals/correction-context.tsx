"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { ChevronRight, MessageSquareQuote } from "lucide-react";
import { createContext, memo, useContext, useId, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import type { ConversationTurn } from "../thread-session-reducer";
import { approvalPreviewTitle, correctionPointers, correctionRecord } from "./approval-model";
import { ApprovalReview } from "./approval-review";
import styles from "./correction-context.module.css";

export const CorrectionSources = createContext<readonly ConversationTurn[]>([]);

export const CorrectionContext = memo(function CorrectionContext({ event }: { event: ExecutionEvent }) {
  const refs = correctionPointers(event);
  const { locale } = useI18n();
  const [state, setState] = useState<"initial" | "open" | "closed">("initial");
  const open = state === "open";
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!refs.length) return null;
  const label = locale === "zh" ? `本轮带入了 ${refs.length} 条调整`
    : refs.length === 1 ? "1 earlier change included" : `${refs.length} earlier changes included`;
  return <div className={styles.context} onKeyDown={e => {
    if (!open || e.key !== "Escape") return;
    e.stopPropagation();
    setState("closed");
    trigger.current?.focus({ preventScroll: true });
  }}>
    <button ref={trigger} className={styles.trigger} type="button" aria-expanded={open} aria-controls={id}
      onClick={() => setState(open ? "closed" : "open")}>
      <MessageSquareQuote size={15} aria-hidden />{label}<ChevronRight size={14} aria-hidden />
    </button>
    <div id={id} className={styles.panel} inert={!open} data-open={open}>
      <div>{state !== "initial" && <CorrectionList runId={event.run_id} refs={refs} />}</div>
    </div>
  </div>;
});

// Only an inspected receipt needs to subscribe to the surrounding conversation.
function CorrectionList({ runId, refs }: { runId: string; refs: ReturnType<typeof correctionPointers> }) {
  const turns = useContext(CorrectionSources);
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const index = turns.findIndex(turn => turn.runId === runId);
  return <div className={styles.content}>
    <p>{zh ? "仅作对话参考，新的更改仍需你确认。"
      : "For context only. New changes still need your approval."}</p>
    <ol>
      {refs.map(ref => {
        const source = turns.find((turn, i) => i < index && turn.runId === ref.run_id);
        const record = source?.status === "completed" && !source.optimistic && !source.taskStep
          ? correctionRecord(ref, source.events) : undefined;
        if (!record) return <li key={ref.event_id}><p>{zh ? "暂时无法核对这条调整的原记录" : "Original change unavailable"}</p></li>;
        const origin = source?.confirmedInput ? { message: source.confirmedInput } : undefined;
        const revisionIndex = record.series?.findIndex(candidate => candidate.revision?.approvalId === record.id) ?? -1;
        const revision = record.series?.[revisionIndex];
        return <li key={ref.event_id}>
          <div className={styles.row}>
            <bdi>{record.labels?.[locale]?.title || approvalPreviewTitle(record.title, record.tool) || t("Action details")}</bdi>
            <ApprovalReview record={record} origin={origin} />
          </div>
          <blockquote dir="auto">{record.correction}</blockquote>
          {revision && <ApprovalReview record={{ ...revision, series: record.series }} origin={origin}
            revisionIndex={revisionIndex} />}
        </li>;
      })}
    </ol>
  </div>;
}
