"use client";

import { ArrowDownRight, ChevronDown, CircleMinus, History, MessageCircleReply, ShieldCheck, ShieldX } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { approvalPreviewTitle } from "../approvals/approval-model";
import { AnswerPassage } from "../questions/answer-passage";
import type { ResultDecision, resultDecisionGroups, StepResult } from "./task-result-model";
import styles from "./task-result-decisions.module.css";

function ActionScope({ entry }: { entry: Extract<ResultDecision, { kind: "action" }> }) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  const title = approvalPreviewTitle(entry.title, entry.tool) || t("Action details");
  const preview = entry.preview;
  if (!preview || (!preview.fields.length && !preview.partial)) return <p className={styles.context} dir="auto">{title}</p>;
  return <div className={styles.scope} data-open={open}>
    <button type="button" aria-expanded={open} aria-controls={id}
      aria-label={`${title} · ${locale === "zh" ? "操作详情" : "Action details"}`} onClick={() => setOpen(!open)}>
      <span dir="auto">{title}</span><ChevronDown size={14} aria-hidden />
    </button>
    <div id={id} className={styles.body} inert={!open} aria-hidden={!open}>
      <div>
        {!!preview.fields.length && <dl>
          {preview.fields.map(({ label, value }, index) => <div key={index}><dt>{label}</dt><dd dir="auto">{value}</dd></div>)}
        </dl>}
        {preview.partial && <p>{locale === "zh" ? "部分操作信息不可查看。" : "Some action details are hidden."}</p>}
      </div>
    </div>
  </div>;
}

function Decision({ entry }: { entry: ResultDecision }) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const when = entry.at ? new Date(entry.at) : null;
  const time = when && Number.isFinite(when.getTime()) && (
    <time dateTime={entry.at ?? undefined} title={when.toLocaleString(zh ? "zh-CN" : "en-US")}>
      {when.toLocaleTimeString(zh ? "zh-CN" : "en-US", { hour: "2-digit", minute: "2-digit" })}
    </time>
  );
  if (entry.kind === "question") {
    const Icon = entry.skipped ? CircleMinus : MessageCircleReply;
    return <div className={styles.entry} data-result-input={entry.id}>
      <div className={styles.meta}>
        <Icon size={15} aria-hidden />
        <span>{entry.skipped ? (zh ? "已跳过提问" : "Question skipped") : t("Your answer")}</span>{time}
      </div>
      <p className={styles.context} dir="auto">{entry.question}</p>
      {!entry.skipped && <p dir="auto">{entry.answer || (zh ? "未保存回答内容" : "Answer text unavailable")}</p>}
      {entry.reference && <AnswerPassage part={entry.reference} stepLabel={entry.stepLabel} />}
    </div>;
  }

  const allowed = entry.decision === "approved";
  const Icon = allowed ? ShieldCheck : ShieldX;
  const outcome = entry.outcome === "succeeded" ? t("Action completed")
    : entry.outcome === "failed" ? t("Action failed") : (zh ? "执行结果未确认" : "Outcome unconfirmed");
  return <div className={styles.entry} data-result-approval={entry.id} data-decision={entry.decision}>
    <div className={styles.meta}>
      <Icon size={15} aria-hidden />
      <span>{allowed ? (zh ? "允许一次" : "Allowed once") : (zh ? "已拒绝" : "Declined")}
        {allowed && <span data-outcome={entry.outcome}> · {outcome}</span>}
      </span>{time}
    </div>
    <ActionScope entry={entry} />
    {entry.note && <p dir="auto">{entry.note}</p>}
  </div>;
}

export function ResultDecisions({ groups, onView, onClose }: {
  groups: ReturnType<typeof resultDecisionGroups>;
  onView?: (step: StepResult, trigger: HTMLButtonElement) => void;
  onClose?: () => void;
}) {
  const zh = useI18n().locale === "zh";
  const [state, setState] = useState<"unread" | "open" | "closed">("unread");
  const toggle = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!groups.length) return null;
  const entries = groups.flatMap(group => group.entries);
  const hasAnswers = entries.some(entry => entry.kind === "question");
  const hasActions = entries.some(entry => entry.kind === "action");
  const label = hasAnswers && hasActions ? (zh ? "我的回答与决定" : "Your answers and decisions")
    : hasAnswers ? (zh ? "问答记录" : "Your questions and answers") : (zh ? "操作确认记录" : "Your decisions");
  const open = state === "open";
  function close() {
    setState("closed");
    onClose?.();
    toggle.current?.focus({ preventScroll: true });
    toggle.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  return <section className={styles.history} data-result-decisions="" data-open={open}
    onKeyDown={event => {
      if (event.key !== "Escape" || !open || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <button ref={toggle} type="button" className={styles.toggle} aria-expanded={open} aria-controls={id}
      onClick={() => open ? close() : setState("open")}>
      <History size={16} aria-hidden />{label}<span>{entries.length}</span><ChevronDown size={15} aria-hidden />
    </button>
    <div id={id} className={styles.body} inert={!open} aria-hidden={!open}>
      <div>
        {state !== "unread" && groups.map(({ step, entries }) => {
          const ordinal = zh ? `第 ${step.ordinal + 1} 步` : `Step ${step.ordinal + 1}`;
          return <section key={step.id} className={styles.step} data-decision-step={step.id}>
            {onView && <button type="button" className={styles.jump} data-view-step-reply=""
              aria-label={`${ordinal} · ${step.title} · ${zh ? "查看回复" : "View reply"}`}
              onClick={event => onView(step, event.currentTarget)}>
              <span>{ordinal}</span><strong>{step.title}</strong>
              <span className={styles.view}>{zh ? "查看回复" : "View reply"}<ArrowDownRight size={14} aria-hidden /></span>
            </button>}
            {entries.map(entry => <Decision key={entry.kind + entry.id} entry={entry} />)}
          </section>;
        })}
      </div>
    </div>
  </section>;
}
