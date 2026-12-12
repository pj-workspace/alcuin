"use client";

import { ArrowLeft, ChevronRight, Clock3, CornerDownRight, MessageSquarePlus, PencilLine, Undo2 } from "lucide-react";
import type { Task, TaskIntervention } from "@alcuin/contracts";
import { useI18n } from "@/shared/lib/i18n";
import { canWithdrawGuidance, isTaskTerminal } from "./task-projection";
import { guidanceMatchesReply, taskResultModel } from "./task-result-model";
import styles from "./task-guidance.module.css";

export function guidanceForTask(task: Task) {
  return (task.interventions ?? []).filter(item => item.kind !== "interrupt" && item.task_id === task.id);
}

function destination(item: TaskIntervention) {
  return item.target_step_id ?? (item.status === "pending" || item.reason === "withdrawn" ? item.requested_step_id : null);
}

function receipt(item: TaskIntervention, step: number, zh: boolean) {
  if (item.status === "rejected") {
    if (item.reason === "withdrawn") {
      if (step && item.requested_step_id) return zh ? `已撤回 · 第 ${step} 步` : `Withdrawn · Step ${step}`;
      return zh ? "已撤回" : "Withdrawn";
    }
    if (item.reason === "task_step_limit_reached") return zh ? "未使用，步骤已达上限" : "Unused · Step limit reached";
    if (item.reason === "step_not_applied") return zh ? "未使用，未送达指定步骤" : "Unused · Not sent to requested step";
    if (item.reason === "plan_replaced") return zh ? "未使用，计划已更换" : "Unused · Plan replaced";
    if (item.reason === "task_cancelled") return zh ? "未使用，任务已停止" : "Unused · Task stopped";
    if (item.reason === "task_failed") return zh ? "未使用，任务失败" : "Unused · Task failed";
    return zh ? "未使用" : "Unused";
  }
  if (item.status === "pending" && !item.target_step_id) {
    if (!item.requested_step_id) return zh ? "等待处理" : "Queued";
    if (!step) return zh ? "指定步骤不可用" : "Requested step unavailable";
    return zh ? `已预约第 ${step} 步` : `Scheduled for step ${step}`;
  }
  if (!step && item.target_step_id) return zh ? "已分配给早前计划" : "Assigned to earlier plan";
  if (!step) return zh ? "已记录，步骤未知" : "Recorded · Step unavailable";
  if (!item.target_run_id) return zh ? `已分配给第 ${step} 步` : `Assigned to step ${step}`;
  return zh ? `已交给第 ${step} 步` : `Sent to step ${step}`;
}

export function GuidanceSummary({ task, onOpen }: { task: Task; onOpen: () => void }) {
  const zh = useI18n().locale === "zh";
  const items = guidanceForTask(task);
  const queued = isTaskTerminal(task.status) ? [] : items.filter(canWithdrawGuidance);
  const scheduled = queued.findLast(item => item.requested_step_id);
  const latest = scheduled ?? queued.at(-1) ?? items.at(-1);
  if (!latest) return null;
  const pending = queued.length;
  const count = zh ? `${pending} 条等待处理` : `${pending} queued`;
  const label = receipt(latest, task.plan.steps.findIndex(step => step.id === destination(latest)) + 1, zh);
  const status = scheduled && pending > 1 ? `${count} · ${label}` : pending && !scheduled ? count : label;
  return (
    <button type="button" className={styles.summary} onClick={onOpen} data-guidance-summary="">
      <MessageSquarePlus size={15} aria-hidden />
      <span>{zh ? "我的补充" : "Your guidance"} · {items.length}</span>
      <span className={styles.preview}>{latest.message}</span>
      <span role="status" aria-atomic="true">
        <span key={latest.id + status} className={styles.change}>{status}</span>
        <ChevronRight size={14} aria-hidden />
      </span>
    </button>
  );
}

type HistoryProps = {
  task: Task;
  items: TaskIntervention[];
  busy: boolean;
  onWithdraw: (id: string) => void;
  onRestore?: (id: string) => void;
  onStep: (id: string, stepId: string) => void;
  onReply: (id: string) => void;
};

export function GuidanceHistory({ task, items, onWithdraw, onRestore, onStep, onReply, busy }: HistoryProps) {
  const zh = useI18n().locale === "zh";
  if (!items.length) return null;
  const terminal = isTaskTerminal(task.status);
  const canUndo = !terminal && items.some(canWithdrawGuidance);
  const scheduled = items.some(item => item.requested_step_id && canWithdrawGuidance(item));
  const result = taskResultModel(task);
  const replies = result ? [result.source, ...result.steps] : [];
  return (
    <section className={styles.history} data-guidance-history="">
      <h3 tabIndex={-1}><MessageSquarePlus size={16} aria-hidden />{zh ? "我的补充" : "Your guidance"}</h3>
      {canUndo && <p>{scheduled
        ? (zh ? "指定步骤开始时优先带上预约的补充。其他步骤或重试按顺序带上一条普通补充。"
          : "Scheduled guidance takes priority when its step starts. Other steps and retries take one general message in order.")
        : (zh ? "每次开始新步骤或重试时，按顺序带上一条。当前步骤不变。"
          : "Each new step or retry takes one message in order. The current step stays unchanged.")}</p>}
      <ol>
        {items.map(item => {
          const stepIndex = task.plan.steps.findIndex(step => step.id === destination(item));
          const step = task.plan.steps[stepIndex];
          const label = receipt(item, stepIndex + 1, zh);
          const when = new Date(item.created_at);
          return (
            <li key={item.id} data-state={item.status}>
              <div className={styles.meta}>
                <time dateTime={item.created_at} title={when.toLocaleString(zh ? "zh-CN" : "en")}>
                  {when.toLocaleTimeString(zh ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit" })}
                </time>
                <span role="status" tabIndex={-1}>
                  <span key={label} className={styles.change}>
                    {canWithdrawGuidance(item) && <Clock3 size={13} aria-hidden />}{label}
                  </span>
                </span>
                {!terminal && canWithdrawGuidance(item) &&
                  <button type="button" disabled={busy} onClick={event => {
                    // Keep keyboard focus on the receipt when the action disappears.
                    event.currentTarget.parentElement?.querySelector<HTMLElement>('[role="status"]')?.focus({ preventScroll: true });
                    onWithdraw(item.id);
                  }}>
                    <Undo2 size={14} aria-hidden />{zh ? "撤回" : "Withdraw"}
                  </button>}
                {!terminal && onRestore && item.status === "rejected" && item.reason === "withdrawn" &&
                  <button type="button" disabled={busy} onClick={() => onRestore(item.id)}>
                    <PencilLine size={14} aria-hidden />{zh ? "放回草稿" : "Add to draft"}
                  </button>}
              </div>
              <p dir="auto">{item.message}</p>
              {step && item.status !== "rejected" && <div className={styles.links}>
                <button type="button" className={styles.destination} data-guidance-destination={item.id} onClick={() => onStep(item.id, step.id)}>
                  <CornerDownRight size={14} aria-hidden /><span>{step.title}</span><ChevronRight size={14} aria-hidden />
                </button>
                {replies.some(reply => reply && guidanceMatchesReply(task.id, item, reply)) &&
                  <button type="button" className={styles.reply} data-guidance-reply={item.id} onClick={() => onReply(item.id)}>
                    {zh ? "查看回复" : "View reply"}
                  </button>}
              </div>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function StepGuidance({ task, stepId, returnToHistory }: {
  task: Task;
  stepId: string;
  returnToHistory?: { id: string; onBack: () => void };
}) {
  const zh = useI18n().locale === "zh";
  const stepIndex = task.plan.steps.findIndex(item => item.id === stepId);
  const step = task.plan.steps[stepIndex];
  return guidanceForTask(task).filter(item => item.status !== "rejected" && destination(item) === stepId).map(item => {
    const attempt = step?.attempts.find(entry => entry.id === item.target_attempt_id);
    const label = item.requested_step_id ? receipt(item, stepIndex + 1, zh) : (zh ? "这一步的补充要求" : "Guidance for this step");
    return <div key={item.id} className={styles.note} data-guidance-id={item.id} data-scheduled={canWithdrawGuidance(item) || undefined} tabIndex={-1}>
      <strong aria-live="polite">
        <span key={label} className={styles.change}>
          {canWithdrawGuidance(item) && <Clock3 size={13} aria-hidden />}{label}
        </span>
        {attempt && step && step.attempts.length > 1 && (zh ? ` · 第 ${attempt.number} 次尝试` : ` · Attempt ${attempt.number}`)}
      </strong>
      <p dir="auto">{item.message}</p>
      {returnToHistory?.id === item.id && (
        <button className={styles.back} type="button" onClick={returnToHistory.onBack}>
          <ArrowLeft size={14} aria-hidden />{zh ? "返回补充记录" : "Back to guidance"}
        </button>
      )}
    </div>;
  });
}
