"use client";

import { Clock3, RotateCcw } from "lucide-react";
import type { Task, TaskStep, TaskClarification } from "@alcuin/contracts";

import { useI18n } from "@/shared/lib/i18n";
import { TaskDocumentList, type TaskDocumentListProps } from "./task-document-list";
import { taskCopy } from "./task-copy";
import { remainingTaskEvidence } from "./task-artifact-model";
import { TaskEvidenceList } from "./task-evidence-list";

export function TaskStepDetail({ task, step, children, clarifications, historical, ...documentProps }: TaskDocumentListProps & {
  task: Task;
  step: TaskStep | null;
  historical?: Pick<TaskClarification, "step_id" | "step_title">;
  clarifications?: TaskClarification[];
  children?: React.ReactNode;
}) {
  const { locale } = useI18n();
  const copy = taskCopy(locale);
  if (!step) return historical ? (
    <section className="task-step-detail" data-task-step-id={historical.step_id}>
      <header><div><small>{copy.earlierPlan}</small><h3>{historical.step_title ?? copy.previousStep}</h3></div></header>
      {children}
    </section>
  ) : null;
  const otherEvidence = remainingTaskEvidence(step.evidence, documentProps.documents).filter(item => item.kind !== "tool_result" || !clarifications?.some(input => input.id === item.resource_id && input.step_id === step.id));
  const showAttempts = step.attempts.length > 1 || step.attempts.some(attempt => attempt.error);
  const attemptLabels = {
    queued: copy.queued, running: copy.running, waiting_for_user: copy.waitingForUser,
    waiting_for_approval: copy.waitingForApproval, completed: copy.completed,
    failed: copy.stepFailed, interrupted: copy.interrupted, cancelled: copy.stepCancelled,
  };

  return (
    <section className="task-step-detail" data-step-status={step.status} data-task-step-id={step.id}>
      <header>
        <div><small>{copy.stepDetails}</small><h3>{step.title}</h3></div>
        {showAttempts && <span className="task-attempt-count"><RotateCcw size={11} />{copy.attempts} · {step.attempts.length}</span>}
      </header>
      {step.description && <p className="task-step-description">{step.description}</p>}
      {children}
      <TaskDocumentList {...documentProps} />
      {showAttempts && (
        <ol className="task-attempt-list" aria-label={copy.attempts}>
          {step.attempts.map((attempt) => (
            <li data-attempt-status={attempt.status} key={attempt.id}>
              <span><Clock3 size={11} /></span>
              <strong>#{attempt.number}</strong>
              <small>{attemptLabels[attempt.status]}</small>
              {attempt.error && <p>{attempt.error}</p>}
            </li>
          ))}
        </ol>
      )}
      {otherEvidence.length > 0 && <div className="task-detail-evidence">
        <h4>{copy.evidence}</h4>
        <TaskEvidenceList task={task} evidence={otherEvidence} />
      </div>}
    </section>
  );
}
