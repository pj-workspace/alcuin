"use client";

import { useState } from "react";
import { ArrowRight, Bookmark, ChevronRight, LoaderCircle, RotateCcw, Trash2 } from "lucide-react";

import { useI18n } from "@/shared/lib/i18n";
import type { TaskProposalController } from "./use-task-proposal";

export function PlanDraftReturn({ recovery, disabled, checking, onResume, landing }: {
  recovery: TaskProposalController["recovery"];
  disabled: boolean;
  checking: boolean;
  landing: boolean;
  onResume(): void;
}) {
  const zh = useI18n().locale === "zh";
  const [removing, setRemoving] = useState(false);
  const { saved, persistence, unavailable } = recovery;
  const plan = saved?.proposal;
  const pending = saved?.submitting;
  const preview = plan?.refinement?.phase === "preview";
  const action = checking ? (zh ? "核对中…" : "Checking…")
    : unavailable ? (zh ? "重试" : "Retry")
    : pending ? (zh ? "核对提交" : "Check submission")
    : (zh ? "继续编辑" : "Resume plan");
  const label = unavailable ? (zh ? "无法读取此标签页的计划草稿" : "Couldn’t read the saved plan")
    : pending ? (zh ? "提交结果待核对" : "Submission not confirmed")
    : preview ? (zh ? "计划调整待查看" : "Changes to review")
    : (zh ? "计划草稿" : "Draft plan");
  const steps = plan?.draft?.steps.length;
  const heading = plan?.draft?.goal.trim() || plan?.goal;
  const status = <>{label}{steps && !pending && (zh ? ` · ${steps} 步` : steps === 1 ? " · 1 step" : ` · ${steps} steps`)}</>;
  const volatile = persistence === "memory" && <small>{zh ? "刷新后丢失" : "Lost on reload"}</small>;
  return (
    <section className={landing ? "plan-landing" : undefined} aria-label={zh ? "上次的计划" : "Saved plan"}>
      {landing && plan?.draft && <div className="plan-landing-body">
        <div className="plan-landing-label"><Bookmark size={15} />{status}{volatile}</div>
        <h2>{heading}</h2>
        {pending ? <p>{zh ? "先核对任务是否已创建。核对时不会启动任务。" : "Check whether the task was created. Checking won’t start it."}</p>
          : <ol>{plan.draft.steps.map(step => <li key={step.id}>
            <span>{step.ordinal + 1}</span>{step.title.trim() || (zh ? "未命名步骤" : "Untitled step")}
          </li>)}</ol>}
      </div>}
      <div className="plan-return">
        {removing ? <>
          <span role="alert">{pending ? (zh ? "仅删除本地草稿，已创建的任务不受影响。" : "Delete the local copy? Existing tasks are unaffected.")
            : (zh ? "删除这份计划草稿？" : "Delete this draft?")}</span>
          <button type="button" onClick={() => setRemoving(false)}>{zh ? "保留" : "Keep"}</button>
          <button type="button" className="plan-delete" onClick={recovery.clear}>{zh ? "确认删除" : "Delete"}</button>
        </> : <>
          {landing ? <button type="button" className="plan-continue" disabled={checking || disabled} onClick={onResume}>
            {action}{checking ? <LoaderCircle size={16} className="task-control-spinner" /> : <ArrowRight size={16} />}
          </button> : <button type="button" className="plan-return-main" disabled={checking || disabled}
            onClick={unavailable ? recovery.retry : onResume} aria-label={action}>
            <Bookmark size={17} />
            <span><strong>{status}</strong>
              {plan && <small>{heading}</small>}
              {volatile}
            </span>
            <span className="plan-resume">{action}
              {checking ? <LoaderCircle size={14} className="task-control-spinner" /> : unavailable ? <RotateCcw size={14} /> : <ChevronRight size={15} />}
            </span>
          </button>}
          <button type="button" disabled={checking} aria-label={zh ? "删除计划草稿" : "Delete plan draft"} onClick={() => setRemoving(true)}>
            <Trash2 size={15} />
          </button>
        </>}
      </div>
    </section>
  );
}
