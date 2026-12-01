import type { Task, TaskEvidence } from "@alcuin/contracts";

export type OpenTaskArtifact = (artifactId: string, trigger: HTMLButtonElement) => void;

export type TaskDocument = { artifactId: string; stepId: string; title: string; createdAt: string };

export function taskDocuments(task: Task & { evidence?: TaskEvidence[] }): TaskDocument[] {
  const documents = new Map<string, TaskDocument>();
  for (const item of [...(task.evidence ?? []), ...task.plan.steps.flatMap(step => step.evidence)]) {
    if (item.task_id !== task.id || item.kind !== "artifact" || !item.resource_id?.trim()) continue;
    const key = JSON.stringify([item.step_id, item.resource_id]);
    const previous = documents.get(key);
    if (!previous || previous.createdAt <= item.created_at) {
      documents.set(key, { artifactId: item.resource_id, stepId: item.step_id, title: item.label, createdAt: item.created_at });
    }
  }
  return [...documents.values()];
}

/** A linked source carries evidence beyond the document itself. */
export function remainingTaskEvidence(evidence: TaskEvidence[], documents: TaskDocument[]) {
  const linked = new Set(documents.map(doc => JSON.stringify([doc.stepId, doc.artifactId])));
  return evidence.filter(item => item.kind !== "artifact" || Boolean(item.source_uri?.trim())
    || !linked.has(JSON.stringify([item.step_id, item.resource_id])));
}
