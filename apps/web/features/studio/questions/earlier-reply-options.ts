import { savedReplyKind, type ConversationTurn } from "../thread-session-reducer.ts";

export type EarlierReply = ConversationTurn & { runId: string };

// CorrectionSources is scoped to one thread. Require the destination in
// that same timeline before offering any saved messages from it.
export function earlierReplyOptions(turns: readonly ConversationTurn[], runId: string) {
  const end = turns.findIndex(turn => turn.runId === runId);
  if (end < 1 || turns[end].taskStep || turns[end].inputOrigin) return [];
  return turns.slice(0, end).filter((turn): turn is EarlierReply =>
    !turn.taskStep && !turn.inputOrigin && savedReplyKind(turn) === "complete" &&
    !turn.events.some(event => event.run_id === turn.runId && event.type === "run.started" &&
      event.payload.invocation === "requested_tool")).reverse();
}
