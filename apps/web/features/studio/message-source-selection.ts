import type { MessageReferencePointer } from "@alcuin/contracts";
import type { AnswerHistory } from "./questions/answer-history";

// Only label a pair linked by an actual revision in this conversation. The
// order in the composer can differ when one excerpt was already selected.
export function pairedRevisionId(
  threadId: string | null, pointers: readonly MessageReferencePointer[] | undefined,
  revises: (id: string) => string | null | undefined,
): string | undefined {
  if (!threadId || pointers?.length !== 2 || pointers.some(p => p.role !== "assistant" || p.thread_id !== threadId)) return;
  const first = pointers[0]!.run_id;
  const second = pointers[1]!.run_id;
  if (first === second) return;
  if (revises(first) === second) return first;
  if (revises(second) === first) return second;
}

// A single run can answer several questions. Compare positions within one
// verified history only, even when the quoted replies are out of order.
export function pairedAnswerId(
  threadId: string | null, pointers: readonly MessageReferencePointer[] | undefined, history: AnswerHistory,
): string | undefined {
  if (!threadId || pointers?.length !== 2 || pointers.some(p => p.role !== "assistant" || p.thread_id !== threadId)) return;
  const first = pointers[0]!.run_id;
  const second = pointers[1]!.run_id;
  if (first === second) return;
  for (const { entries, numbers } of history.values()) {
    const original = entries[0];
    if (original?.source?.answerReference?.threadId !== threadId) continue;
    const a = first === original.runId ? 0 : numbers.get(first);
    const b = second === original.runId ? 0 : numbers.get(second);
    if (a !== undefined && b !== undefined) return a > b ? first : second;
  }
}

// Source pointers count Unicode code points; native textarea ranges use UTF-16 and LF.
export function sourceSelectionMap(before: string, excerpt: string, after: string) {
  const raw = before + excerpt + after;
  const normalize = (value: string) => value.replace(/\r\n?/g, "\n");
  const initialStart = normalize(before).length;
  const initialEnd = normalize(before + excerpt).length;
  const offsets = [0];
  let position = 0;
  for (const [unit] of raw.matchAll(/\r\n|[\s\S]/gu)) {
    // A DOM boundary inside an astral character has no corresponding source position.
    if (unit.length === 2 && unit !== "\r\n") offsets.push(-1);
    position += unit === "\r\n" ? 2 : 1;
    offsets.push(position);
  }
  const start = [...before].length;
  const splitNewline = offsets[initialStart] !== start || offsets[initialEnd] !== start + [...excerpt].length;
  return { text: normalize(raw), offsets, initialStart, initialEnd, splitNewline };
}

// Locate by offset so repeated sentences retain their own source position.
export function sentenceSelection(text: string, selectionStart: number, selectionEnd: number,
  direction: string, locale: string, hasEarlier = false, hasLater = false): [number, number] | "clipped" | null {
  if (!text) return null;
  // For a forward selection the active caret follows the last selected character.
  const active = direction === "backward" || selectionStart === selectionEnd ? selectionStart : selectionEnd - 1;
  const index = Math.max(0, Math.min(active, text.length - 1));
  const segment = new Intl.Segmenter(locale, { granularity: "sentence" }).segment(text).containing(index);
  if (!segment) return null;
  const trimmed = segment.segment.trim();
  if (!trimmed) return null;
  const start = segment.index + segment.segment.length - segment.segment.trimStart().length;
  const end = start + trimmed.length;
  // Outer window boundaries can fall mid-sentence. Internal segment boundaries
  // are known; at the outer edge require a visible line break or sentence ending.
  const lineBreak = /[\r\n\u0085\u2028\u2029]/;
  if (hasEarlier && segment.index === 0 && !lineBreak.test(text.slice(0, start))) return "clipped";
  if (hasLater && segment.index + segment.segment.length === text.length &&
      !lineBreak.test(text.slice(end)) && !/[\p{Sentence_Terminal}…][\p{Pe}\p{Pf}"'’”]*$/u.test(trimmed)) return "clipped";
  return [start, end];
}
