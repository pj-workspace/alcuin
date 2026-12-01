import type { CitationReferencePointer, Task, TaskEvidence } from "@alcuin/contracts";

export function taskCitationPointer(task: Task, evidence: TaskEvidence): CitationReferencePointer | null {
  if (evidence.kind !== "citation" || evidence.task_id !== task.id || !evidence.resource_id || !evidence.attempt_id) return null;
  const step = task.plan.steps.find(item => item.id === evidence.step_id && item.task_id === task.id);
  const attempt = step?.attempts.find(item => item.id === evidence.attempt_id && item.task_id === task.id && item.step_id === step.id);
  return attempt?.run_id ? { run_id: attempt.run_id, event_id: evidence.resource_id } : null;
}
