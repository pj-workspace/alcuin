"use client";

import { ChevronRight, CircleAlert, FileOutput, Flag, ListChecks, MessageCircleQuestion, PencilLine, ShieldCheck } from "lucide-react";
import { clsx } from "clsx";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { QuestionCard } from "../questions/question-card";
import { useI18n } from "@/shared/lib/i18n";
import { taskCopy } from "./task-copy";
import { TaskControls, type TaskControlHandlers } from "./task-controls";
import { TaskEvidenceList } from "./task-evidence-list";
import { remainingTaskEvidence, taskDocuments, type OpenTaskArtifact } from "./task-artifact-model";
import { TaskDocumentList } from "./task-document-list";
import { TaskPlanEditor } from "./task-plan-editor";
import { TaskResult } from "./task-result";
import type { TaskPlanDraft, TaskSessionState } from "./task-session-reducer";
import { TaskStepDetail } from "./task-step-detail";
import { TaskStepList } from "./task-step-list";

type QuestionLanding = { inputId: string; stepId: string };
export type TaskCanvasLanding = QuestionLanding | { resultTaskId: string } | { documentTab: TaskCanvasTab };

export type TaskCanvasTab = "plan" | "evidence" | "result";

export function TaskCanvas({
  session,
  onSelectStep,
  openingArtifactId,
  onOpenArtifact,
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
  landing?: TaskCanvasLanding | null;
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean) => Promise<void>;
  openingArtifactId?: string | null;
  onOpenArtifact: OpenTaskArtifact;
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

  const [evidenceLanding, setEvidenceLanding] = useState<QuestionLanding | null>(null);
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
  const resultLanding = landing && "resultTaskId" in landing && landing.resultTaskId === task?.id ? landing : null;
  useLayoutEffect(() => {
    if (landing && "documentTab" in landing) setTab(landing.documentTab);
  }, [landing]);
  const focusedResult = useRef<typeof resultLanding>(null);
  useEffect(() => {
    if (resultLanding) setTab("result");
    setEvidenceLanding(landing && "inputId" in landing ? landing : null);
  }, [landing, resultLanding]);
  useLayoutEffect(() => {
    if (!resultLanding || tab !== "result" || resultLanding === focusedResult.current) return;
    const heading = surface.current?.querySelector<HTMLElement>(".task-result > header h3");
    if (heading) {
      heading.focus({ preventScroll: true });
      focusedResult.current = resultLanding;
    }
  }, [resultLanding, tab]);
  const focusedLanding = useRef<QuestionLanding | null>(null);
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

  const documents = taskDocuments(task);
  const selectedStep = task.plan.steps.find((step) => step.id === session.selectedStepId) ?? null;
  const selectedQuestions = task.clarifications?.filter(item => item.step_id === session.selectedStepId) ?? [];
  const allEvidence = [...new Map([...task.evidence, ...task.plan.steps.flatMap(step => step.evidence)]
    .map(item => [item.id, item])).values()];
  const remainingEvidence = remainingTaskEvidence(allEvidence, documents);
  const extraQuestions = (task.clarifications ?? []).filter(input => (input.status !== "pending"
    || !task.plan.steps.some(step => step.id === input.step_id)) && !allEvidence.some(item => item.kind === "tool_result" && item.resource_id === input.id && item.step_id === input.step_id));
  const stepIds = [...new Set([...task.plan.steps.map(step => step.id), ...allEvidence.map(item => item.step_id),
    ...extraQuestions.map(input => input.step_id)])];
  function openQuestion(inputId: string, stepId: string) {
    onSelectStep(stepId);
    setEvidenceLanding({ inputId, stepId });
  }
  const historical = selectedStep ? undefined : selectedQuestions[0];
  const progress = session.projection.progress;
  const pendingStepNumber = pending ? task.plan.steps.findIndex(step => step.id === pending.step_id) + 1 : 0;
  const stepContext = pendingStepNumber
    ? `${locale === "zh" ? `第 ${pendingStepNumber} 步` : `Step ${pendingStepNumber}`} · ${task.plan.steps[pendingStepNumber - 1].title}`
    : null;

  return (
    <section ref={surface} className="task-canvas" data-task-canvas data-task-id={task.id} data-task-status={task.status}>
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
        <button type="button" role="tab" aria-selected={tab === "evidence"} className={clsx(tab === "evidence" && "active")} onClick={() => setTab("evidence")}><ShieldCheck size={13} />{copy.evidence}<span>{documents.length + remainingEvidence.length + extraQuestions.length}</span></button>
        <button type="button" role="tab" aria-selected={tab === "result"} className={clsx(tab === "result" && "active")} onClick={() => setTab("result")}><FileOutput size={13} />{copy.result}</button>
      </nav>

      {session.error && (
        <div className="task-canvas-error" role="alert">
          <CircleAlert size={14} /><span>{session.error}</span>
          {onDismissError && <button type="button" onClick={onDismissError}>{copy.cancel}</button>}
        </div>
      )}

      <div className="task-canvas-body" key={tab} data-task-tab={tab}>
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
                <TaskStepDetail documents={documents.filter(doc => doc.stepId === selectedStep?.id)} openingArtifactId={openingArtifactId} onOpenArtifact={onOpenArtifact} task={task} step={selectedStep} historical={historical} clarifications={task.clarifications}>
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
            {stepIds.map(stepId => {
              const stepDocuments = documents.filter(doc => doc.stepId === stepId);
              const items = remainingEvidence.filter(item => item.step_id === stepId);
              const questions = extraQuestions.filter(item => item.step_id === stepId);
              if (!items.length && !questions.length && !stepDocuments.length) return null;
              const index = task.plan.steps.findIndex(step => step.id === stepId);
              const title = task.plan.steps[index]?.title ?? task.clarifications?.find(item => item.step_id === stepId)?.step_title;
              const stepLabel = index < 0 ? copy.earlierPlan : locale === "zh" ? `第 ${index + 1} 步` : `Step ${index + 1}`;
              return <section className="task-evidence-group" key={stepId}>
                <h3><small>{stepLabel}</small>{title ?? copy.previousStep}</h3>
                <TaskDocumentList showHeading={items.length + questions.length > 0} documents={stepDocuments} openingArtifactId={openingArtifactId} onOpenArtifact={onOpenArtifact} />
                {questions.length > 0 && <ul className="task-evidence-list">{questions.map(input => (
                  <li key={input.id} data-resource-id={input.id}>
                    <button type="button" className="task-evidence-open" onClick={() => openQuestion(input.id, input.step_id)}>
                      <MessageCircleQuestion size={16} aria-hidden />
                      <span className="task-evidence-copy"><strong>{input.question}</strong>{input.answer && <span>{input.answer}</span>}</span>
                      <ChevronRight size={16} aria-hidden />
                    </button>
                  </li>
                ))}</ul>}
                <TaskEvidenceList task={task} empty={false} evidence={items} clarifications={task.clarifications} onOpenClarification={openQuestion} />
              </section>;
            })}
            {!allEvidence.length && !extraQuestions.length && <p className="task-evidence-empty">{copy.noEvidence}</p>}
            {task.checkpoints.length > 0 && (
              <details className="task-checkpoints">
                <summary><Flag size={15} aria-hidden />{locale === "zh" ? "完成记录" : "Completion records"}<small>{task.checkpoints.length}</small><ChevronRight size={16} aria-hidden /></summary>
                <ol>{task.checkpoints.map((checkpoint) => <li key={checkpoint.id}><span>{checkpoint.sequence}</span><strong>{checkpoint.after_step_id ? task.plan.steps.find((step) => step.id === checkpoint.after_step_id)?.title ?? copy.checkpoint : copy.checkpoint}</strong><small>{new Date(checkpoint.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en")}</small></li>)}</ol>
              </details>
            )}
          </div>
        )}
        {tab === "result" && <TaskResult documents={documents} openingArtifactId={openingArtifactId} onOpenArtifact={onOpenArtifact} key={task.id} task={task} />}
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
