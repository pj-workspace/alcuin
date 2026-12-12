import type { ExecutionEvent } from "@alcuin/contracts";
import { approvalRecords } from "./approvals/approval-model.ts";
import { questionRecords } from "./questions/question-model.ts";
import type { ThreadSessionState } from "./thread-session-reducer";

// A request can arrive in the same batch as the cancellation receipt. Examine its
// decision history even when the terminal run status has closed the visible card.
export function hasUnansweredInteraction(events: ExecutionEvent[]) {
  return questionRecords(events, "waiting_for_input").some((record) => record.state === "pending")
    || approvalRecords(events, "waiting_for_approval").some((record) => record.state === "pending");
}

export function followupStopState(state: ThreadSessionState, threadId: string, runId: string) {
  const turn = state.turns.at(-1);
  if (state.thread?.id !== threadId || turn?.runId !== runId || hasUnansweredInteraction(turn.events)) return "blocked";
  if (state.phase === "idle" && !state.activeRunId && ["cancelled", "completed"].includes(turn.status)) return "ready";
  if (state.phase === "streaming" && state.activeRunId === runId
    && ["queued", "running", "cancel_requested"].includes(turn.status)) return "running";
  return "blocked";
}

export function afterReplyState(state: ThreadSessionState, threadId: string, runId: string, since: number) {
  const turn = state.turns.at(-1);
  if (!turn || state.stop || state.error || turn.status === "cancel_requested") return "blocked";
  // SSE can deliver a request, its resolution and completion in one paint.
  // A new human checkpoint invalidates the earlier decision to send automatically.
  if (turn.events.some(event => event.run_id === runId && event.sequence > since &&
    (event.type === "input.required" || event.type === "approval.required" ||
     event.type === "run.cancel_requested" || event.type === "run.cancelled" || event.type === "run.failed"))) {
    return "blocked";
  }
  const status = followupStopState(state, threadId, runId);
  return status === "ready" && turn.status !== "completed" ? "blocked" : status;
}
