import type { ExecutionEvent, MessageReferenceContext, MessageReferencePart } from "@alcuin/contracts";
import { sourceSelectionMap } from "../message-source-selection.ts";
import { collectCitationSources, resolveCitationSource, type CitationSource } from "./citation-model.ts";
import { validatedMarkers, verifiedQuoteMarkers } from "./quoted-sources.ts";

type DisplayMarker = { start: number; end: number; source: CitationSource | null };
type Span = { start: number; end: number; href: string };

// Both pickers use normalized UTF-16 positions in the field. Only the two edges
// of a replacement are valid positions in the saved Unicode source.
export function displayCitations(raw: ReturnType<typeof sourceSelectionMap>, spans: Span[], sources: CitationSource[], zh: boolean) {
  const offsets: number[] = [];
  const markers: DisplayMarker[] = [];
  let text = "";
  let cursor = 0;
  function copyTo(end: number) {
    text += raw.text.slice(cursor, end);
    while (cursor < end) offsets.push(raw.offsets[cursor++]!);
  }
  for (const span of spans) {
    const source = resolveCitationSource(span.href, sources);
    const label = source ? `[${source.number}]` : zh ? "[引用]" : "[Citation]";
    copyTo(span.start);
    markers.push({ start: text.length, end: text.length + label.length, source });
    offsets.push(raw.offsets[span.start]!);
    for (let i = 1; i < label.length; i++) offsets.push(-1);
    text += label;
    cursor = span.end;
  }
  copyTo(raw.text.length);
  offsets.push(raw.offsets[cursor]!);
  return { text, offsets, markers };
}

// A clipped preview might begin inside a code fence. The server parses the
// entire reply, so we never infer clickable citations from the visible text.
export function reviewMarkers(part: MessageReferencePart, context: MessageReferenceContext) {
  const { reference, before, after } = context;
  if (reference.thread_id !== part.thread_id || reference.run_id !== part.run_id || reference.role !== part.role ||
      reference.start !== part.start || reference.end !== part.end || reference.excerpt !== part.excerpt ||
      part.end - part.start !== [...part.excerpt].length || [...before].length > part.start) return null;
  if (part.role === "user") return [];
  const offset = [...before].length;
  if (context.context_markers === undefined) {
    // Older servers can verify only the selected excerpt.
    if (context.citation_markers === undefined) return [];
    return verifiedQuoteMarkers(part, part.excerpt, context)?.map(marker => ({
      ...marker, start: marker.start + offset, end: marker.end + offset,
    })) ?? null;
  }
  const text = before + part.excerpt + after;
  return validatedMarkers(text, context.context_markers);
}

export function reviewSelection(context: MessageReferenceContext, markers: NonNullable<MessageReferenceContext["context_markers"]>,
  events: ExecutionEvent[], zh: boolean) {
  const { before, reference, after } = context;
  const raw = sourceSelectionMap(before, reference.excerpt, after);
  const sources = collectCitationSources(events.filter(e => e.run_id === reference.run_id));
  const spans = markers.map(marker => ({
    start: raw.offsets.indexOf(marker.start), end: raw.offsets.indexOf(marker.end),
    href: "alcuin-citation:" + marker.citation_id,
  }));
  const result = displayCitations(raw, spans, sources, zh);
  // A legacy selection can cut through a marker. Never extend it silently.
  const start = raw.offsets[raw.initialStart]!;
  const end = raw.offsets[raw.initialEnd]!;
  const initialStart = result.offsets.findIndex(offset => offset >= start);
  let initialEnd = result.offsets.indexOf(end);
  const splitMarker = result.offsets[initialStart] !== start || initialEnd === -1;
  if (initialEnd === -1) initialEnd = Math.max(initialStart,
    result.offsets.findLastIndex(offset => offset >= 0 && offset < end));
  return { ...result, initialStart, initialEnd, splitMarker, splitNewline: raw.splitNewline };
}
