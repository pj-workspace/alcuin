"use client";

import type { Task } from "@alcuin/contracts";
import { ArrowLeft, BookOpen, ChevronLeft, ChevronRight, Link2 } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { AnswerQuoteContext } from "../reply-quote-context";
import { useStepAnswerQuote } from "./step-answer-quote";
import { TaskResult } from "./task-result";
import { availableStepReplies, type StepResult } from "./task-result-model";
import styles from "./task-step-review.module.css";

type Origin = "question" | "approval" | "plan" | "result";
type Open = (step: StepResult, trigger: HTMLButtonElement, origin: Origin) => void;
type Visit = {
  scope: string;
  landing: object | null | undefined;
  trigger: HTMLButtonElement;
  origin: Origin;
  inputId?: string;
  step: StepResult;
};

export function useStepReview(task: Task | null, landing: object | null | undefined, canvas: RefObject<HTMLElement | null>) {
  const scope = task && JSON.stringify([task.workspace_id, task.thread_id, task.id]);
  const replies = useMemo(() => task ? availableStepReplies(task) : [], [task]);
  const [visit, setVisit] = useState<Visit | null>(null);
  const returning = useRef<{ trigger: HTMLButtonElement; inputId?: string } | null>(null);
  // A request opened from another part of Studio takes precedence over this reader.
  const active = visit && visit.scope === scope && visit.landing === landing ? visit : null;
  useLayoutEffect(() => {
    if (visit && !active) setVisit(null);
    const entry = returning.current;
    if (!entry || active) return;
    returning.current = null;
    const attached = entry.inputId && canvas.current?.querySelector<HTMLButtonElement>(
      `[data-task-input-id="${CSS.escape(entry.inputId)}"] [data-show-passage]`);
    const trigger = attached || entry.trigger;
    const target = trigger.isConnected && trigger.getClientRects().length ? trigger
      : canvas.current?.querySelector<HTMLElement>(".task-result > header h3, [data-step-results] > h3")
        ?? canvas.current?.querySelector<HTMLElement>('.task-canvas-tabs [aria-selected="true"]');
    target?.focus({ preventScroll: true });
    if (attached && attached === target) {
      // Show the answer and its controls together when they fit below the quote.
      const scroller = attached.closest(".task-canvas-body");
      const end = attached.closest("form")?.getBoundingClientRect().bottom;
      const top = attached.getBoundingClientRect().top;
      if (scroller && end && end - top + 16 <= scroller.clientHeight) {
        const inset = Math.min(88, scroller.clientHeight - (end - top) - 8);
        scroller.scrollTo({ top: scroller.scrollTop + top - scroller.getBoundingClientRect().top - inset, behavior: "instant" });
        return;
      }
    }
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [visit, active, canvas]);
  const open: Open = (step, trigger, origin) => {
    const inputId = origin === "question" ? task?.clarifications?.find(item => item.status === "pending")?.id : undefined;
    if (scope) setVisit({ step, trigger, origin, scope, landing, inputId });
  };
  const close = useCallback((inputId?: string) => {
    if (active) returning.current = { trigger: active.trigger, inputId };
    setVisit(null);
  }, [active]);
  const reader = task && active && <StepReader task={task} visit={active} replies={replies}
    onSelect={step => setVisit({ ...active, step })}
    onReturn={close} />;
  return { reader, replies, open };
}

export function ReviewLink({ step, origin, onOpen }: { step: StepResult; origin: Origin; onOpen: Open }) {
  const zh = useI18n().locale === "zh";
  const previous = origin === "question" || origin === "approval";
  const label = zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`;
  return <button type="button" className={styles.link} data-review-previous={previous || undefined}
    data-review-step={step.id} onClick={event => onOpen(step, event.currentTarget, origin)}>
    <BookOpen size={16} aria-hidden />
    <span>{previous ? (zh ? `回看${label}` : `Review step ${step.ordinal + 1}`) : (zh ? "查看这一步的回复" : "Read this step’s reply")}</span>
    {previous && <span dir="auto" title={step.title}>{step.title}</span>}
    <ChevronRight size={15} aria-hidden />
  </button>;
}

export function StepResults({ task, replies, onOpen }: { task: Task; replies: StepResult[]; onOpen: Open }) {
  const zh = useI18n().locale === "zh";
  const stopped = task.status === "cancelled" || task.status === "failed";
  const state = task.status === "cancelled" ? (zh ? "任务已停止" : "Task stopped")
    : task.status === "failed" ? (zh ? "任务未完成" : "Task didn’t finish") : null;
  return <section className={styles.list} data-step-results="">
    <h3 tabIndex={-1}>{zh ? "已完成的步骤" : "Completed steps"}</h3>
    {stopped && <p>{replies.length ? state : zh ? `${state}，没有可查看的步骤回复。` : `${state}. No step replies are available.`}</p>}
    <ol>
      {replies.map(step => <li key={step.runId}>
        <button type="button" data-review-step={step.id} onClick={event => onOpen(step, event.currentTarget, "result")}>
          <span>{zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`}</span>
          <strong dir="auto">{step.title}</strong>
          {step.hasSources && <span className={styles.sources}><Link2 size={14} aria-hidden />{zh ? "含来源" : "Sources"}</span>}
          <ChevronRight size={16} aria-hidden />
        </button>
      </li>)}
    </ol>
  </section>;
}

function StepReader({ task, visit, replies, onSelect, onReturn }: {
  task: Task; visit: Visit; replies: StepResult[]; onSelect: (step: StepResult) => void; onReturn: (inputId?: string) => void;
}) {
  const zh = useI18n().locale === "zh";
  const back = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const index = replies.findIndex(item => item.id === visit.step.id && item.runId === visit.step.runId
    && item.attemptId === visit.step.attemptId);
  const step = replies[index];
  const answer = useStepAnswerQuote(task, step, visit.inputId, onReturn, zh);
  const origin = visit.origin;
  const label = origin === "question" && task.clarifications?.some(item => item.status === "pending")
    ? (zh ? "返回提问" : "Back to question")
    : origin === "approval" && task.approvals?.some(item => item.state === "pending")
      ? (zh ? "返回审核" : "Back to approval")
      : origin === "result" ? (zh ? "返回结果" : "Back to results") : (zh ? "返回计划" : "Back to plan");
  useLayoutEffect(() => {
    const heading = panel.current?.querySelector<HTMLElement>("h3");
    (heading ?? back.current)?.focus({ preventScroll: true });
  }, [step?.runId]);
  return <section className={styles.reader} data-step-reader="" aria-label={zh ? "步骤回复" : "Step reply"}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.contains(event.target as Node)
        || document.querySelector("dialog:modal, .citation-preview")) return;
      event.preventDefault();
      event.stopPropagation();
      onReturn();
    }}>
    <div className={styles.toolbar}>
      <button type="button" ref={back} data-return-to-step="" onClick={() => onReturn()}>
        <ArrowLeft size={17} aria-hidden />{label}
      </button>
      {step && replies.length > 1 && <div>
        <button type="button" aria-label={zh ? "上一条步骤回复" : "Previous step reply"} data-review-prev=""
          disabled={!index} onClick={() => onSelect(replies[index - 1])}><ChevronLeft size={18} aria-hidden /></button>
        <span>{index + 1} / {replies.length}</span>
        <button type="button" aria-label={zh ? "下一条步骤回复" : "Next step reply"} data-review-next=""
          disabled={index === replies.length - 1} onClick={() => onSelect(replies[index + 1])}><ChevronRight size={18} aria-hidden /></button>
      </div>}
    </div>
    <div key={visit.step.runId} ref={panel} className={styles.page} data-step-page="">
      {step ? <AnswerQuoteContext.Provider value={answer}>
        <TaskResult task={task} reviewing={step} />
      </AnswerQuoteContext.Provider> : <p role="status">
        {zh ? "计划已更新，无法核对原来的步骤回复。" : "The plan changed and the original reply could not be verified."}
      </p>}
    </div>
  </section>;
}
