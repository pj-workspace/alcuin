import type { ExecutionEvent, Run } from "@alcuin/contracts";
import type { ConversationTurn } from "../thread-session-reducer.ts";

const terminal = new Set(["completed", "failed", "cancelled"]);

function complete(events: ExecutionEvent[], runId: string, status: string) {
  if (!Array.isArray(events) || events[0]?.type !== "run.started" || events.at(-1)?.type !== `run.${status}`) return false;
  const seen = new Set<string>();
  for (const [index, event] of events.entries()) {
    if (event?.run_id !== runId || event.sequence !== index + 1 || typeof event.id !== "string"
      || !event.id.trim() || seen.has(event.id) || typeof event.type !== "string" || !event.type.trim()
      || typeof event.timestamp !== "string" || !Number.isFinite(Date.parse(event.timestamp))
      || !event.payload || typeof event.payload !== "object" || Array.isArray(event.payload)) return false;
    if (index && event.type === "run.started") return false;
    if (index < events.length - 1 && ["run.completed", "run.failed", "run.cancelled"].includes(event.type)) return false;
    seen.add(event.id);
  }
  return true;
}

export function activityRequest({ runId, status, events }: Pick<ConversationTurn, "runId" | "status" | "events">,
  workspaceId: string, threadId: string) {
  if (!runId?.trim() || !workspaceId.trim() || !threadId.trim() || !terminal.has(status)
    || complete(events, runId, status)) return null;
  return { workspaceId, threadId, runId, status, events };
}

export function snapshotEvents(request: NonNullable<ReturnType<typeof activityRequest>>,
  run: Pick<Run, "id" | "workspace_id" | "thread_id" | "status"> & { events: ExecutionEvent[] }) {
  if (run?.id !== request.runId || run.workspace_id !== request.workspaceId || run.thread_id !== request.threadId
    || run.status !== request.status || !complete(run.events, request.runId, request.status)) return null;
  // Compact stream payloads can differ from persisted payloads. Their event identities must agree.
  for (const event of request.events) {
    const saved = run.events[event.sequence - 1];
    if (event.run_id !== run.id || !saved || saved.id !== event.id || saved.type !== event.type) return null;
  }
  return run.events;
}
