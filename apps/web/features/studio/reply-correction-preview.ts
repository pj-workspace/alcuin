import { collectCitationSources } from "./citations/citation-model.ts";
import { replyPickerSource } from "./citations/portable-citations.ts";
import { savedReplyKind, type ConversationTurn } from "./thread-session-reducer.ts";

export function canCorrectReply(turn?: ConversationTurn) {
  return !!turn && !turn.inputOrigin && !turn.taskStep && savedReplyKind(turn) === "complete";
}

// Read the exact selected occurrence, even if a phrase is repeated. The field
// uses display offsets while the server always receives the original range.
export function correctionPassage(
  turn: ConversationTurn, selection: { start: number; end: number; excerpt: string }, zh: boolean, compact = false,
) {
  const { assistantText, events } = turn;
  const { start, end, excerpt } = selection;
  if (!canCorrectReply(turn) || [...assistantText].slice(start, end).join("") !== excerpt) return;
  const view = replyPickerSource(assistantText, collectCitationSources(events), zh);
  const from = view.offsets.indexOf(start);
  const to = view.offsets.indexOf(end);
  if (from < 0 || to <= from) return;
  const before = Array.from(view.text.slice(0, from));
  const after = Array.from(view.text.slice(to));
  const radius = compact ? (zh ? 16 : 24) : (zh ? 34 : 62);
  return {
    before: (before.length > radius ? "…" : "") + before.slice(-radius).join(""),
    excerpt: view.text.slice(from, to),
    after: after.slice(0, radius).join("") + (after.length > radius ? "…" : ""),
  };
}
