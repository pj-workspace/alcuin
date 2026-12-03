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
