import type { Task } from "@alcuin/contracts";
import type { TaskCanvasLanding } from "./task-canvas";
import type { StudioLocation } from "../studio-location";

export function findTaskInteraction(task: Task | null, destination?: StudioLocation | null) {
  if (!task || !destination || destination.kind === "message" || destination.kind === "task" || !destination.runId ||
      destination.threadId !== task.thread_id || (destination.taskId && destination.taskId !== task.id)) return;
  if (destination.kind === "question") {
    return task.clarifications?.find(item => item.id === destination.inputId && item.run_id === destination.runId);
  }
  return task.approvals?.find(item => item.id === destination.approvalId && item.run_id === destination.runId);
}

export function requestsByRun(items?: readonly { run_id: string; id: string }[]) {
  const result = new Map<string, string[]>();
  for (const item of items ?? []) {
    const ids = result.get(item.run_id) ?? [];
    ids.push(item.id);
    result.set(item.run_id, ids);
  }
  return result;
}

export function matchesTaskLink(task: Task | null, workspaceId: string, threadId: string | null, taskId?: string): boolean {
  return Boolean(taskId && task?.id === taskId && task.thread_id === threadId && task.workspace_id === workspaceId);
}

export function taskLinkLanding(task: Task): TaskCanvasLanding {
  if (task.status === "completed") return { resultTaskId: task.id };
  return taskPlanLanding(task);
}

export function taskPlanLanding(task: Task | null): TaskCanvasLanding {
  const approval = task?.approvals?.find(item => item.state === "pending");
  if (approval) return { approvalId: approval.id, stepId: approval.step_id };
  const question = task?.clarifications?.find(item => item.status === "pending");
  if (question) return { inputId: question.id, stepId: question.step_id };
  return { documentTab: "plan" };
}
