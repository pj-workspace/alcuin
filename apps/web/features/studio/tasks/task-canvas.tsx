"use client";

import { ChevronDown, ChevronRight, CircleAlert, FileOutput, Flag, ListChecks, MessageCircleQuestion, PencilLine, ShieldCheck } from "lucide-react";
import { clsx } from "clsx";
import type { MessageReferencePart } from "@alcuin/contracts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { approvalDraftKey, approvalDrafts } from "../approvals/approval-draft";
import { ApprovalCard, approvalStateLabels } from "../approvals/approval-card";
import { approvalPreviewTitle, taskApprovalRecord, type ApprovalDecision } from "../approvals/approval-model";
import { QuestionCard } from "../questions/question-card";
import { resumeResponseFocus } from "../request-draft-focus";
import { useI18n } from "@/shared/lib/i18n";
import { taskCopy } from "./task-copy";
import { TaskControls, type TaskControlHandlers } from "./task-controls";
import { GuidanceHistory, guidanceForTask, StepGuidance } from "./task-guidance";
import { StepGuidanceButton, guidanceFailure } from "./guidance-picker";
import { guidanceDestinations } from "./task-projection";
import { TaskEvidenceList } from "./task-evidence-list";
import { remainingTaskEvidence, taskDocuments, type OpenTaskArtifact } from "./task-artifact-model";
import { TaskDocumentList } from "./task-document-list";
import { TaskPlanEditor } from "./task-plan-editor";
import { TaskResult } from "./task-result";
import { TaskReport } from "./task-report";
import { answerStepLabel } from "./task-result-model";
import type { TaskPlanDraft, TaskSessionState } from "./task-session-reducer";
import { TaskStepDetail } from "./task-step-detail";
import { TaskStepList } from "./task-step-list";
import { ReviewLink, StepResults, useStepReview } from "./task-step-review";

type QuestionLanding = { inputId: string; stepId: string };
type StepLanding = QuestionLanding | { guidanceId: string; stepId: string } | { approvalId: string; stepId: string };
export type TaskCanvasLanding = StepLanding | { guidanceTaskId: string } | { resultTaskId: string } | { documentTab: TaskCanvasTab };

export type TaskCanvasTab = "plan" | "evidence" | "result";

// A long brief must leave room for the question, controls and step evidence.
function TaskGoal({ goal }: { goal: string }) {
  const { locale } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = heading.current;
    if (!element || expanded) return;
    element.scrollTop = 0;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [expanded, goal]);
  const zh = locale === "zh";
  return <>
    <h2 className="task-goal" id={id} ref={heading} data-expanded={expanded} tabIndex={expanded ? 0 : undefined}>{goal}</h2>
    {clipped && <button type="button" className="task-goal-toggle" aria-controls={id} aria-expanded={expanded}
      onClick={() => setExpanded(value => !value)}>
      {expanded ? (zh ? "收起目标" : "Show less") : (zh ? "查看完整目标" : "Show full goal")}<ChevronDown size={14} aria-hidden />
    </button>}
  </>;
}

export function TaskCanvas({
  session,
  onSelectStep,
  onShowCurrent,
  openingArtifactId,
  onOpenArtifact,
  onAnswer,
  onWithdraw,
  onGuideStep,
  onRestoreGuidance,
  onDecision,
  approvalBusy,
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
  approvalBusy: boolean;
  onDecision: (runId: string, approvalId: string, decision: ApprovalDecision, note?: string) => Promise<void>;
  onWithdraw: (id: string) => void;
  onGuideStep?: (stepId: string) => void;
  onRestoreGuidance?: (id: string) => void;
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean, reference?: MessageReferencePart) => Promise<void>;
  openingArtifactId?: string | null;
  onOpenArtifact: OpenTaskArtifact;
  onShowCurrent?: () => void;
  onSelectStep: (stepId: string) => void;
  onBeginPlanEdit: () => void;
  onPlanDraftChange: (draft: TaskPlanDraft) => void;
  onSavePlan: () => void;
  onCancelPlanEdit: () => void;
  onCommand: TaskControlHandlers["onCommand"];
  onDismissError?: () => void;
}) {
  const { locale, t } = useI18n();
  const copy = taskCopy(locale);
  const [pane, setTab] = useState<TaskCanvasTab | { taskId: string; guidanceId: string }>("plan");
  const tab = typeof pane === "string" ? pane : "evidence";
  const task = session.projection.task;

  const [evidenceLanding, setEvidenceLanding] = useState<StepLanding | null>(null);
  const surface = useRef<HTMLElement>(null);
  const review = useStepReview(task, landing, surface);
  // A decision can arrive while its step is not selected.
  useEffect(() => {
    if (!task) return;
    for (const item of task.approvals ?? []) {
      if (item.state !== "pending") approvalDrafts.clear(approvalDraftKey(task.workspace_id, task.thread_id, item.run_id, item.id));
    }
  }, [task]);
  const pendingApproval = task?.approvals?.find(item => item.state === "pending");
  const pending = task?.clarifications?.find(input => input.status === "pending");
  const pendingId = pending?.id ?? pendingApproval?.id;
  const isApprovalPrompt = !pending && Boolean(pendingApproval);
  const pendingStepId = pending?.step_id ?? pendingApproval?.step_id;
  const [visiblePrompt, setVisiblePrompt] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingId || tab !== "plan" || session.selectedStepId !== pendingStepId) return;
    const panel = surface.current?.querySelector(".task-canvas-body");
    const prompt = panel?.querySelector(isApprovalPrompt
      ? `[data-approval-id="${CSS.escape(pendingId)}"] .action-confirmation-heading`
      : `[data-task-input-id="${CSS.escape(pendingId)}"] .agent-question-prompt`);
    if (!panel || !prompt) return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisiblePrompt(entry?.isIntersecting ? pendingId : null);
    }, { root: panel });
    observer.observe(prompt);
    return () => observer.disconnect();
  }, [pendingId, pendingStepId, isApprovalPrompt, tab, session.selectedStepId]);
  const resultLanding = landing && "resultTaskId" in landing && landing.resultTaskId === task?.id ? landing : null;
  const guidanceLanding = landing && "guidanceTaskId" in landing && landing.guidanceTaskId === task?.id ? landing : null;
  const focusedGuidance = useRef<typeof guidanceLanding>(null);
  const returnToReceipt = useRef<{ id: string; from: "destination" | "reply" } | null>(null);
  useLayoutEffect(() => {
    if (tab !== "evidence" || !returnToReceipt.current) return;
    const { id, from } = returnToReceipt.current;
    returnToReceipt.current = null;
    const target = surface.current?.querySelector<HTMLElement>(`[data-guidance-${from}="${CSS.escape(id)}"]`)
      ?? surface.current?.querySelector<HTMLElement>("[data-guidance-history] h3");
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }, [pane, tab]);
  useLayoutEffect(() => {
    if (!guidanceLanding || guidanceLanding === focusedGuidance.current) return;
    if (pane !== "evidence") { setTab("evidence"); return; }
    const heading = surface.current?.querySelector<HTMLElement>("[data-guidance-history] h3");
    if (heading) {
      heading.closest(".task-canvas-body")?.scrollTo({ top: 0, behavior: "instant" });
      heading.focus({ preventScroll: true });
      focusedGuidance.current = guidanceLanding;
    }
  }, [guidanceLanding, pane]);
  const focusedResult = useRef<typeof resultLanding>(null);
  useLayoutEffect(() => {
    // Apply the destination and its tab together. A previous question must not
    // switch a newly reopened result back to the plan on the next render.
    const step = landing && "stepId" in landing ? landing : null;
    setEvidenceLanding(step);
    if (step) setTab("plan");
    else if (resultLanding) setTab("result");
    else if (landing && "documentTab" in landing) setTab(landing.documentTab);
  }, [landing, resultLanding]);
  useLayoutEffect(() => {
    if (!resultLanding || tab !== "result" || resultLanding === focusedResult.current) return;
    const heading = surface.current?.querySelector<HTMLElement>(".task-result > header h3, [data-step-results] > h3");
    if (heading) {
      heading.closest(".task-canvas-body")?.scrollTo({ top: 0, behavior: "instant" });
      heading.focus({ preventScroll: true });
      focusedResult.current = resultLanding;
    }
  }, [resultLanding, tab]);
  const focusedLanding = useRef<StepLanding | null>(null);
  useLayoutEffect(() => {
    if (!evidenceLanding || focusedLanding.current === evidenceLanding || tab !== "plan"
      || evidenceLanding.stepId !== session.selectedStepId) return;
    const isApproval = "approvalId" in evidenceLanding;
    const guidance = "guidanceId" in evidenceLanding;
    const selector = guidance ? `[data-guidance-id="${CSS.escape(evidenceLanding.guidanceId)}"]` : isApproval
      ? `[data-approval-id="${CSS.escape(evidenceLanding.approvalId)}"]`
      : `[data-task-input-id="${CSS.escape(evidenceLanding.inputId)}"] .agent-question`;
    const card = surface.current?.querySelector<HTMLElement>(selector);
    const focus = guidance ? card : card?.querySelector<HTMLElement>(isApproval ? ".action-confirmation-heading strong"
      : card.dataset.state === "pending" ? ".agent-question-prompt" : "h3");
    if (!focus || !card) return;
    focus.focus({ preventScroll: true });
    const body = card.closest<HTMLElement>(".task-canvas-body");
    if (body) {
      const cardBounds = card.getBoundingClientRect();
      const detail = card.closest(".task-step-detail");
      const reviewLink = card.dataset.state === "pending" && detail?.querySelector("[data-review-previous]");
      const context = reviewLink || (guidance || (isApproval && card.dataset.state === "pending")
        ? detail?.querySelector(":scope > header h3") : null);
      const headingTop = context?.getBoundingClientRect().top;
      const inset = 12;
      let targetTop = cardBounds.top - inset;
      if (headingTop !== undefined) {
        const space = body.clientHeight - (cardBounds.bottom - headingTop);
        if (space >= 0) targetTop = headingTop - Math.min(inset, space);
        else if (reviewLink && focus.getBoundingClientRect().bottom - headingTop + inset < body.clientHeight) {
          targetTop = headingTop - inset;
        }
      }
      body.scrollTo({ top: body.scrollTop + targetTop - body.getBoundingClientRect().top, behavior: "instant" });
    }
    focusedLanding.current = evidenceLanding;
    if (!guidance) resumeResponseFocus(card);
  }, [evidenceLanding, tab, session.selectedStepId, task?.clarifications, task?.approvals, session.planDraft]);

  // A conversational turn must not gain Task UI until the server creates a Task.
  if (!task) return null;

  const guidance = guidanceForTask(task);
  const guidanceReply = typeof pane !== "string" && pane.taskId === task.id ? pane : null;
  const documents = taskDocuments(task);
  const selectedStep = task.plan.steps.find((step) => step.id === session.selectedStepId) ?? null;
  const selectedReply = review.replies.find(step => step.id === selectedStep?.id);
  const previousReply = selectedStep && selectedStep.id === pendingStepId
    ? review.replies.findLast(step => step.ordinal < selectedStep.ordinal) : null;
  const showSteps = task.status !== "completed" && (review.replies.length > 0
    || task.status === "cancelled" || task.status === "failed");
  const guidanceDestination = onGuideStep && selectedStep && guidanceDestinations(task)
    .find(item => !item.reserved && item.step.id === selectedStep.id);
  const selectedQuestions = task.clarifications?.filter(item => item.step_id === session.selectedStepId) ?? [];
  const approvals = task.approvals ?? [];
  const selectedApprovals = approvals.filter(item => item.step_id === session.selectedStepId);
  const receipts = approvals.filter(item => item.state !== "pending");
  const allEvidence = [...new Map([...task.evidence, ...task.plan.steps.flatMap(step => step.evidence)]
    .map(item => [item.id, item])).values()];
  const remainingEvidence = remainingTaskEvidence(allEvidence, documents);
  const extraQuestions = (task.clarifications ?? []).filter(input => (input.status !== "pending"
    || !task.plan.steps.some(step => step.id === input.step_id)) && !allEvidence.some(item => item.kind === "tool_result" && item.resource_id === input.id && item.step_id === input.step_id));
  const stepIds = [...new Set([...task.plan.steps.map(step => step.id), ...allEvidence.map(item => item.step_id),
    ...receipts.map(item => item.step_id), ...extraQuestions.map(input => input.step_id)])];
  function openStepLanding(target: StepLanding) {
    onSelectStep(target.stepId);
    setTab("plan");
    setEvidenceLanding(target);
  }
  function openQuestion(inputId: string, stepId: string) {
    openStepLanding({ inputId, stepId });
  }
  const historical = selectedStep ? undefined : selectedQuestions[0] ?? selectedApprovals[0];
  const progress = session.projection.progress;
  const pendingStepNumber = pendingStepId ? task.plan.steps.findIndex(step => step.id === pendingStepId) + 1 : 0;
  const stepContext = pendingStepNumber
    ? `${locale === "zh" ? `第 ${pendingStepNumber} 步` : `Step ${pendingStepNumber}`} · ${task.plan.steps[pendingStepNumber - 1].title}`
    : null;

  return (
    <section ref={surface} className="task-canvas" data-task-canvas data-task-id={task.id} data-task-status={task.status}>
      {review.reader}
      {onShowCurrent && !review.reader && <div className="task-history-banner">
        {locale === "zh" ? "正在查看历史任务" : "Viewing an earlier task"}
        <button type="button" onClick={onShowCurrent}>{locale === "zh" ? "返回当前任务" : "Back to current task"}<ChevronRight size={14} aria-hidden /></button>
      </div>}
      <header className="task-canvas-header">
        <div className="task-canvas-heading">
          <span className="task-canvas-mark"><ListChecks size={15} /></span>
          <div><small className={stepContext ? "task-question-step" : undefined} title={stepContext ?? undefined}>{stepContext ?? copy.task}</small><TaskGoal key={task.goal} goal={task.goal} /></div>
        </div>
        <div className="task-canvas-progress" aria-label={`${copy.progress}: ${progress.percent}%`}>
          <span><strong>{progress.completed}</strong> / {progress.total}</span>
          <i><span style={{ "--task-progress": `${progress.percent}%` } as React.CSSProperties} /></i>
        </div>
      </header>

      <div className="task-canvas-tabs">
        <nav role="tablist" aria-label={copy.taskActivity}>
          <button type="button" role="tab" aria-selected={tab === "plan"} className={clsx(tab === "plan" && "active")} onClick={() => setTab("plan")}><ListChecks size={13} />{copy.plan}<span>{task.plan.steps.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "evidence"} className={clsx(tab === "evidence" && "active")} onClick={() => setTab("evidence")}><ShieldCheck size={13} />{copy.evidence}<span>{documents.length + remainingEvidence.length + extraQuestions.length + receipts.length + guidance.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "result"} className={clsx(tab === "result" && "active")} onClick={() => setTab("result")}><FileOutput size={13} />{copy.result}</button>
        </nav>
        {tab === "result" && !review.reader && <TaskReport
          key={JSON.stringify([task.workspace_id, task.thread_id, task.id, task.plan.id])} task={task} replies={review.replies} />}
      </div>

      {session.phase === "reconnecting" && <div className="task-reconnecting" role="status">
        <span className="micro-loader" aria-hidden />
        {locale === "zh" ? "正在恢复连接，暂时显示上次的进度" : "Reconnecting. Showing the last task update."}
      </div>}
      {session.error && (
        <div className="task-canvas-error" role="alert">
          <CircleAlert size={14} /><span>{session.error === "withdraw-failed"
            ? (locale === "zh" ? "暂时无法撤回。请核对补充记录，只有还在等待的要求可以撤回。" : "Couldn’t confirm withdrawal. Check the history. Only queued messages can be withdrawn.")
            : session.error === "guidance-failed" ? guidanceFailure(locale === "zh") : session.error}</span>
          {onDismissError && <button type="button" onClick={onDismissError}>{copy.cancel}</button>}
        </div>
      )}

      <div className="task-canvas-body" key={guidanceReply?.guidanceId ?? tab} data-task-tab={tab}>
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
                  {previousReply && <ReviewLink step={previousReply} origin={isApprovalPrompt ? "approval" : "question"} onOpen={review.open} />}
                  {selectedReply && <ReviewLink step={selectedReply} origin="plan" onOpen={review.open} />}
                  {selectedApprovals.map(item => {
                    const draftKey = approvalDraftKey(task.workspace_id, task.thread_id, item.run_id, item.id);
                    return <ApprovalCard key={draftKey ?? item.id} draftKey={draftKey} busy={approvalBusy} record={taskApprovalRecord(item)}
                      origin={{ goal: task.goal, step: item.step_title }}
                      onDecision={(decision, note) => onDecision(item.run_id, item.id, decision, note)} />;
                  })}
                  {selectedQuestions.map(item => (
                    <div key={item.id} data-task-input-id={item.id}>
                      <QuestionCard
                        record={{ id: item.id, taskId: task.id, question: item.question, options: item.options,
                          state: item.status === "cancelled" ? "closed" : item.status,
                          answer: item.answer ?? undefined, answeredAt: item.answered_at ?? undefined }}
                        draftScope={{ workspaceId: task.workspace_id, threadId: task.thread_id, runId: item.run_id }}
                        stepReference={item.step_reference}
                        stepLabel={part => answerStepLabel(review.replies, part, locale)}
                        onAnswer={(answer, skip, reference) => onAnswer(item.run_id, item.id, answer, skip, reference)}
                      />
                    </div>
                  ))}
                  {selectedStep && <StepGuidance task={task} stepId={selectedStep.id}
                    returnToHistory={evidenceLanding && "guidanceId" in evidenceLanding ? {
                      id: evidenceLanding.guidanceId,
                      onBack() {
                        returnToReceipt.current = { id: evidenceLanding.guidanceId, from: "destination" };
                        setEvidenceLanding(null);
                        setTab("evidence");
                      },
                    } : undefined} />}
                  {onGuideStep && guidanceDestination && <StepGuidanceButton
                    onClick={() => onGuideStep(guidanceDestination.step.id)} />}
                </TaskStepDetail>
              </div>
            </div>
          )
        )}
        {tab === "evidence" && !guidanceReply && (
          <div className="task-evidence-surface">
            <GuidanceHistory items={guidance} task={task} busy={session.pendingCommands.length > 0 || session.planSaving}
              onReply={guidanceId => setTab({ taskId: task.id, guidanceId })}
              onWithdraw={onWithdraw} onRestore={onRestoreGuidance} onStep={(guidanceId, stepId) => openStepLanding({ guidanceId, stepId })} />
            {stepIds.map(stepId => {
              const stepDocuments = documents.filter(doc => doc.stepId === stepId);
              const items = remainingEvidence.filter(item => item.step_id === stepId);
              const questions = extraQuestions.filter(item => item.step_id === stepId);
              const stepReceipts = receipts.filter(item => item.step_id === stepId);
              if (!stepReceipts.length && !items.length && !questions.length && !stepDocuments.length) return null;
              const index = task.plan.steps.findIndex(step => step.id === stepId);
              const title = task.plan.steps[index]?.title ?? task.clarifications?.find(item => item.step_id === stepId)?.step_title ?? stepReceipts[0]?.step_title;
              const stepLabel = index < 0 ? copy.earlierPlan : locale === "zh" ? `第 ${index + 1} 步` : `Step ${index + 1}`;
              return <section className="task-evidence-group" key={stepId}>
                <h3><small>{stepLabel}</small>{title ?? copy.previousStep}</h3>
                <TaskDocumentList showHeading={items.length + questions.length + stepReceipts.length > 0} documents={stepDocuments} openingArtifactId={openingArtifactId} onOpenArtifact={onOpenArtifact} />
                {stepReceipts.length > 0 && <ul className="task-evidence-list">{stepReceipts.map(item => (
                  <li key={item.id} data-resource-id={item.id}>
                    <button type="button" className="task-evidence-open" onClick={() => openStepLanding({ approvalId: item.id, stepId: item.step_id })}>
                      <ShieldCheck size={16} aria-hidden />
                      <span className="task-evidence-copy">
                        <strong>{item.approval_labels?.[locale]?.title || approvalPreviewTitle(item.title, item.tool) || t("Action details")}</strong>
                        <span>{t(approvalStateLabels[item.state])}{item.note && ` · ${item.note}`}</span>
                      </span>
                      <ChevronRight size={16} aria-hidden />
                    </button>
                  </li>
                ))}</ul>}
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
            {!guidance.length && !allEvidence.length && !extraQuestions.length && !receipts.length && <p className="task-evidence-empty">{copy.noEvidence}</p>}
            {task.checkpoints.length > 0 && (
              <details className="task-checkpoints">
                <summary><Flag size={15} aria-hidden />{locale === "zh" ? "完成记录" : "Completion records"}<small>{task.checkpoints.length}</small><ChevronRight size={16} aria-hidden /></summary>
                <ol>{task.checkpoints.map((checkpoint) => <li key={checkpoint.id}><span>{checkpoint.sequence}</span><strong>{checkpoint.after_step_id ? task.plan.steps.find((step) => step.id === checkpoint.after_step_id)?.title ?? copy.checkpoint : copy.checkpoint}</strong><small>{new Date(checkpoint.created_at).toLocaleString(locale === "zh" ? "zh-CN" : "en")}</small></li>)}</ol>
              </details>
            )}
          </div>
        )}
        {tab === "result" && showSteps && <StepResults task={task} replies={review.replies} onOpen={review.open} />}
        {((tab === "result" && !showSteps) || guidanceReply) && <TaskResult documents={documents} openingArtifactId={openingArtifactId} onOpenArtifact={onOpenArtifact} key={task.id} task={task}
          fromGuidance={guidanceReply ? {
            id: guidanceReply.guidanceId,
            onBack() {
              returnToReceipt.current = { id: guidanceReply.guidanceId, from: "reply" };
              setTab("evidence");
            },
          } : undefined} />}
      </div>

      <footer className="task-canvas-footer">
        {pending && (visiblePrompt !== pending.id || tab !== "plan" || session.selectedStepId !== pending.step_id) && (
          <button className="task-question-jump" type="button" onClick={() => openQuestion(pending.id, pending.step_id)}><MessageCircleQuestion size={16} aria-hidden />{copy.answerQuestion}</button>
        )}
        {isApprovalPrompt && pendingApproval && (visiblePrompt !== pendingApproval.id || tab !== "plan" || session.selectedStepId !== pendingApproval.step_id) && (
          <button className="task-question-jump" type="button" onClick={() => openStepLanding({ approvalId: pendingApproval.id, stepId: pendingApproval.step_id })}><ShieldCheck size={16} aria-hidden />{locale === "zh" ? "查看待审核操作" : "Review action"}</button>
        )}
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
