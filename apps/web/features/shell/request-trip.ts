import type { PendingRequestItem, TaskActivityItem } from "@alcuin/contracts";
import type { DraftSelection } from "@/features/studio/composer-draft-store";

export type RequestOrigin = {
  workspaceId: string;
  threadId: string | null;
  agentId: string;
  explicitAssistant: boolean;
  selection?: DraftSelection;
};

export type VisitTarget = PendingRequestItem | Pick<TaskActivityItem, "thread_id" | "task_id">;

export function requestHref(item: VisitTarget) {
  if (!("kind" in item)) return "/studio?" + new URLSearchParams({ thread: item.thread_id, task: item.task_id });
  const query = new URLSearchParams({ thread: item.thread_id, run: item.run_id, [item.kind]: item.request_id });
  if (item.task_id) query.set("task", item.task_id);
  return "/studio?" + query;
}

export function originHref(origin: RequestOrigin) {
  const query = new URLSearchParams({ thread: origin.threadId ?? "new" });
  if (!origin.threadId && origin.explicitAssistant) query.set("agent", origin.agentId);
  return "/studio?" + query;
}

export function nextRequest(items: PendingRequestItem[], href: string) {
  const current = items.findIndex(item => requestHref(item) === href);
  if (current === -1) return items[0];
  return items.length > 1 ? items[(current + 1) % items.length] : undefined;
}

// A bookmark for this tab only. The target is compared, never navigated to.
// Always build a local return URL from identifiers, never from saved URLs.
export function readRequestOrigin(raw: string | null, workspaceId: string, href: string): RequestOrigin | null {
  if (!raw) return null;
  try {
    const { target, origin } = JSON.parse(raw);
    if (target !== href || origin?.workspaceId !== workspaceId || typeof origin.explicitAssistant !== "boolean"
      || typeof origin.agentId !== "string" || !origin.agentId
      || (origin.threadId !== null && (typeof origin.threadId !== "string" || !origin.threadId))) return null;
    const { selection, agentId, threadId, explicitAssistant } = origin;
    const result: RequestOrigin = { workspaceId, threadId, agentId, explicitAssistant };
    if (selection && [selection.start, selection.end, selection.length].every(Number.isSafeInteger)
      && selection.start >= 0 && selection.start <= selection.end && selection.end <= selection.length
      && ["forward", "backward", "none"].includes(selection.direction)) {
      const { start, end, length, direction } = selection;
      result.selection = { start, end, length, direction };
    }
    return result;
  } catch {
    return null;
  }
}
