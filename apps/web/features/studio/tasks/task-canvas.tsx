"use client";

import { CircleAlert, FileOutput, Flag, ListChecks, MessageCircleQuestion, PencilLine, ShieldCheck } from "lucide-react";
import { clsx } from "clsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { QuestionCard } from "../questions/question-card";
import { useI18n } from "@/shared/lib/i18n";
import { taskCopy } from "./task-copy";
import { TaskControls, type TaskControlHandlers } from "./task-controls";
import { TaskEvidenceList } from "./task-evidence-list";
import { TaskPlanEditor } from "./task-plan-editor";
import { TaskResult } from "./task-result";
import type { TaskPlanDraft, TaskSessionState } from "./task-session-reducer";
import { TaskStepDetail } from "./task-step-detail";
import { TaskStepList } from "./task-step-list";

type TaskCanvasTab = "plan" | "evidence" | "result";

export function TaskCanvas({
  session,
  onSelectStep,
  onAnswer,
  landing,
  onBeginPlanEdit,
  onPlanDraftChange,
  onSavePlan,
  onCancelPlanEdit,
  onCommand,
  onDismissError,
}: {
  session: TaskSessionState;
  landing?: { inputId: string; stepId: string } | null;
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean) => Promise<void>;
  onSelectStep: (stepId: string) => void;
  onBeginPlanEdit: () => void;
  onPlanDraftChange: (draft: TaskPlanDraft) => void;
  onSavePlan: () => void;
  onCancelPlanEdit: () => void;
  onCommand: TaskControlHandlers["onCommand"];
  onDismissError?: () => void;
}) {
  const { locale } = useI18n();
  const copy = taskCopy(locale);
  const [tab, setTab] = useState<TaskCanvasTab>("plan");
  const task = session.projection.task;

  const [evidenceLanding, setEvidenceLanding] = useState<typeof landing>(null);
  const surface = useRef<HTMLElement>(null);
  const pending = task?.clarifications?.find(input => input.status === "pending");
  const pendingId = pending?.id;
  const pendingStepId = pending?.step_id;
  const [visiblePrompt, setVisiblePrompt] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingId || tab !== "plan" || session.selectedStepId !== pendingStepId) return;
    const panel = surface.current?.querySelector(".task-canvas-body");
    const prompt = panel?.querySelector(`[data-task-input-id="${CSS.escape(pendingId)}"] .agent-question-prompt`);
    if (!panel || !prompt) return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisiblePrompt(entry?.isIntersecting ? pendingId : null);
    }, { root: panel });
    observer.observe(prompt);
    return () => observer.disconnect();
  }, [pendingId, pendingStepId, tab, session.selectedStepId]);
  useEffect(() => {
    setEvidenceLanding(landing);
  }, [landing]);
  const focusedLanding = useRef<typeof landing>(null);
  useEffect(() => {
    if (evidenceLanding) setTab("plan");
  }, [evidenceLanding]);
  useLayoutEffect(() => {
    if (!evidenceLanding || focusedLanding.current === evidenceLanding || tab !== "plan"
      || evidenceLanding.stepId !== session.selectedStepId) return;
    const card = surface.current?.querySelector<HTMLElement>(`[data-task-input-id="${CSS.escape(evidenceLanding.inputId)}"] .agent-question`);
    const focus = card?.querySelector<HTMLElement>(card.dataset.state === "pending" ? ".agent-question-prompt" : "h3");
    if (!focus || !card) return;
    focus.focus({ preventScroll: true });
    const body = card.closest<HTMLElement>(".task-canvas-body");
    if (body) body.scrollTo({ top: body.scrollTop + card.getBoundingClientRect().top - body.getBoundingClientRect().top - 12, behavior: "instant" });
    focusedLanding.current = evidenceLanding;
  }, [evidenceLanding, tab, session.selectedStepId, task?.clarifications]);

  // A conversational turn must not gain Task UI until the server creates a Task.
  if (!task) return null;

  const selectedStep = task.plan.steps.find((step) => step.id === session.selectedStepId) ?? null;
  const selectedQuestions = task.clarifications?.filter(item => item.step_id === session.selectedStepId) ?? [];
  const earlierQuestions = task.clarifications?.filter(item => !task.plan.steps.some(step => step.id === item.step_id)) ?? [];
  const historical = selectedStep ? undefined : selectedQuestions[0];
  const progress = session.projection.progress;
  const pendingStepNumber = pending ? task.plan.steps.findIndex(step => step.id === pending.step_id) + 1 : 0;
  const stepContext = pendingStepNumber
    ? `${locale === "zh" ? `第 ${pendingStepNumber} 步` : `Step ${pendingStepNumber}`} · ${task.plan.steps[pendingStepNumber - 1].title}`
    : null;

  return (
    <section ref={surface} className="task-canvas" data-task-canvas data-task-status={task.status}>
      <header className="task-canvas-header">
        <div className="task-canvas-heading">
          <span className="task-canvas-mark"><ListChecks size={15} /></span>
          <div><small className={stepContext ? "task-question-step" : undefined} title={stepContext ?? undefined}>{stepContext ?? copy.task}</small><h2>{task.goal}</h2></div>
        </div>
        <div className="task-canvas-progress" aria-label={`${copy.progress}: ${progress.percent}%`}>
          <span><strong>{progress.completed}</strong> / {progress.total}</span>
          <i><span style={{ "--task-progress": `${progress.percent}%` } as React.CSSProperties} /></i>
        </div>
      </header>

      <nav className="task-canvas-tabs" role="tablist" aria-label={copy.taskActivity}>
        <button type="button" role="tab" aria-selected={tab === "plan"} className={clsx(tab === "plan" && "active")} onClick={() => setTab("plan")}><ListChecks size={13} />{copy.plan}<span>{task.plan.steps.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === "evidence"} className={clsx(tab === "evidence" && "active")} onClick={() => setTab("evidence")}><ShieldCheck size={13} />{copy.evidence}<span>{task.evidence.length + earlierQuestions.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === "result"} className={clsx(tab === "result" && "active")} onClick={() => setTab("result")}><FileOutput size={13} />{copy.result}</button>
      </nav>

      {session.error && (
        <div className="task-canvas-error" role="alert">
          <CircleAlert size={14} /><span>{session.error}</span>
          {onDismissError && <button type="button" onClick={onDismissError}>{copy.cancel}</button>}
        </div>
      )}

      <div className="task-canvas-body" key={tab}>
        {tab === "plan" && (
          session.planDraft ? (
            <TaskPlanEditor
              draft={session.planDraft}
              busy={session.planSaving}
              onChange={onPlanDraftChange}
              onSave={onSavePlan}
              onCancel={onCancelPlanEdit}
            />
          ) : (
            <div className="task-plan-surface">
              {!session.planSaving && ["draft", "planning", "ready", "paused"].includes(task.status) && (
                <div className="task-plan-toolbar">
                  <button type="button" onClick={onBeginPlanEdit}><PencilLine size={12} />{copy.editPlan}</button>
                </div>
              )}
              <div className="task-plan-layout">
                <TaskStepList steps={task.plan.steps} selectedStepId={session.selectedStepId} currentStepId={task.current_step_id} onSelect={onSelectStep} />
                <TaskStepDetail step={selectedStep} historical={historical} clarifications={task.clarifications}>
                  {selectedQuestions.map(item => (
                    <div key={item.id} data-task-input-id={item.id}>
                      <QuestionCard
                        record={{ id: item.id, question: item.question, options: item.options,
                          state: item.status === "cancelled" ? "closed" : item.status,
                          answer: item.answer ?? undefined, answeredAt: item.answered_at ?? undefined }}
                        draftScope={{ workspaceId: task.workspace_id, threadId: task.thread_id, runId: item.run_id }}
                        onAnswer={(answer, skip) => onAnswer(item.run_id, item.id, answer, skip)}
                      />
                    </div>
                  ))}
                </TaskStepDetail>
              </div>
            </div>
          )
        )}
        {tab === "evidence" && (
          <div className="task-evidence-surface">
            {task.checkpoints.length > 0 && (
              <section className="task-checkpoints">
                <h3><Flag size={13} />{copy.checkpoint}</h3>
                <ol>{task.checkpoints.map((checkpoint) => <li key={checkpoint.id}><span>{checkpoint.sequence}</span><strong>{checkpoint.after_step_id ? task.plan.steps.find((step) => step.id === checkpoint.after_step_id)?.title ?? copy.checkpoint : copy.checkpoint}</strong><small>{new Date(checkpoint.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en")}</small></li>)}</ol>
              </section>
            )}
            {earlierQuestions.length > 0 && <section aria-label={copy.earlierPlan}>
              <h3>{copy.earlierPlan}</h3>
              <ul className="task-evidence-list">{earlierQuestions.map(input => (
                <li key={input.id} data-resource-id={input.id}>
                  <button type="button" className="task-history-source" onClick={() => {
                    onSelectStep(input.step_id);
                    setEvidenceLanding({ inputId: input.id, stepId: input.step_id });
                  }}><strong>{input.step_title ?? copy.previousStep}</strong><span>{input.question}</span></button>
                </li>
              ))}</ul>
            </section>}
            <TaskEvidenceList empty={earlierQuestions.length === 0} evidence={task.evidence} clarifications={task.clarifications} onOpenClarification={(inputId, stepId) => {
              onSelectStep(stepId);
              setEvidenceLanding({ inputId, stepId });
            }} />
          </div>
        )}
        {tab === "result" && <TaskResult result={task.result} completed={task.status === "completed"} />}
      </div>

      <footer className="task-canvas-footer">
        {pending && (visiblePrompt !== pending.id || tab !== "plan" || session.selectedStepId !== pending.step_id) && (
          <button className="task-question-jump" type="button" onClick={() => {
            onSelectStep(pending.step_id);
            setEvidenceLanding({ inputId: pending.id, stepId: pending.step_id });
          }}><MessageCircleQuestion size={16} aria-hidden />{copy.answerQuestion}</button>
        )}
        {task.pending_intervention && <span className="task-intervention-chip"><i />{task.pending_intervention.message}</span>}
        <TaskControls
          status={task.status}
          pendingCommands={session.pendingCommands}
          retryStepId={task.status === "waiting_for_user"
            ? (selectedStep?.status === "failed" ? selectedStep.id : task.plan.steps.find((step) => step.status === "failed")?.id)
            : null}
          onCommand={onCommand}
        />
      </footer>
    </section>
  );
}
