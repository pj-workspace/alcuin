"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { ChevronRight, MessageSquareQuote } from "lucide-react";
import { memo, useContext, useId, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { CorrectionSources } from "./correction-sources";
import { approvalPreviewTitle, correctionPointers, correctionRecord } from "./approval-model";
import { ApprovalReview } from "./approval-review";
import { answerChangeForReply, answerInContext, answerUpdatePointers } from "../questions/answer-update-model";
import { AnswerHistoryButton } from "../questions/answer-update";
import { AnswerHistoryContext } from "../questions/answer-history-context";
import Link from "next/link";
import styles from "./correction-context.module.css";

export const CorrectionContext = memo(function CorrectionContext({ event, threadId }: { event: ExecutionEvent; threadId: string }) {
  const refs = correctionPointers(event);
  const answers = answerUpdatePointers(event);
  const { locale } = useI18n();
  const label = locale === "zh" ? `本轮带入了 ${refs.length} 条调整`
    : refs.length === 1 ? "1 earlier change included" : `${refs.length} earlier changes included`;
  return <>
    {refs.length > 0 && <Details label={label}><CorrectionList runId={event.run_id} refs={refs} /></Details>}
    {answers.length > 0 && <Details label={locale === "zh" ? "参考的更正" : "Updated answers in context"}>
      <AnswerList threadId={threadId} runId={event.run_id} refs={answers} />
    </Details>}
  </>;
});

function Details({ label, children }: { label: string; children: React.ReactNode }) {
  const [state, setState] = useState<"initial" | "open" | "closed">("initial");
  const open = state === "open";
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  return <div className={styles.context} onKeyDown={e => {
    if (!open || e.key !== "Escape" || !e.currentTarget.contains(e.target as Node)) return;
    e.stopPropagation();
    setState("closed");
    trigger.current?.focus({ preventScroll: true });
  }}>
    <button ref={trigger} className={styles.trigger} type="button" aria-expanded={open} aria-controls={id}
      onClick={() => setState(open ? "closed" : "open")}>
      <MessageSquareQuote size={15} aria-hidden />{label}<ChevronRight size={14} aria-hidden />
    </button>
    <div id={id} className={styles.panel} inert={!open} data-open={open}>
      <div>{state !== "initial" && children}</div>
    </div>
  </div>;
}

function AnswerList({ runId, threadId, refs }: { runId: string; threadId: string; refs: ReturnType<typeof answerUpdatePointers> }) {
  const turns = useContext(CorrectionSources);
  const history = useContext(AnswerHistoryContext);
  const zh = useI18n().locale === "zh";
  return <div className={styles.content}><ol>
    {refs.map(ref => {
      const answer = answerInContext(turns, threadId, runId, ref);
      const change = answer && answerChangeForReply(turns, threadId, runId, ref, history);
      return <li key={ref.input_id}>{answer ? <>
        <div className={styles.row}>
          <bdi>{answer.question}</bdi>
          <Link scroll={false} href={{ pathname: "/studio", query: { thread: threadId, run: ref.run_id, speaker: "user",
            fromThread: threadId, fromRun: runId, fromSpeaker: "assistant" } }}>
            {zh ? "查看更正" : "View update"}
          </Link>
        </div>
        <blockquote dir="auto">{answer.text}</blockquote>
        {change && <div className={styles.changed}>
          <span>{zh ? "此后你更正了回答" : "You updated this answer later"}</span>
          <AnswerHistoryButton target={change.target} threadId={threadId} fromReply={runId} compareFrom={change.then.runId} />
        </div>}
      </> : <p>{zh ? "暂时无法核对这条更正。" : "This update could not be verified."}</p>}</li>;
    })}
  </ol></div>;
}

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
