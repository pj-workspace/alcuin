import type { ExecutionEvent, MessageReferenceContext, MessageReferencePointer } from "@alcuin/contracts";
import { collectCitationSources, resolveCitationSource, type CitationSource } from "./citation-model.ts";

type Markers = NonNullable<MessageReferenceContext["citation_markers"]>;

// A selection may start halfway through a code fence. Only the original message
// can establish whether a marker belonged to prose. Never guess from a snippet.
export function verifiedQuoteMarkers(pointer: MessageReferencePointer, text: string, context: MessageReferenceContext) {
  const { reference, citation_markers: markers } = context;
  if (pointer.role !== "assistant" || pointer.role !== reference.role || pointer.run_id !== reference.run_id ||
      pointer.thread_id !== reference.thread_id || pointer.start !== reference.start || pointer.end !== reference.end ||
      text !== reference.excerpt || !Array.isArray(markers)) return null;
  if (Array.from(text).length !== pointer.end - pointer.start) return null;
  return validatedMarkers(text, markers);
}

export function validatedMarkers(text: string, markers: Markers) {
  if (!Array.isArray(markers)) return null;
  const chars = Array.from(text);
  let cursor = 0;
  for (const { start, end, citation_id } of markers) {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < cursor || end <= start || end > chars.length ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(citation_id) || chars.slice(start, end).join("") !== `[[cite:${citation_id}]]`) return null;
    cursor = end;
  }
  return markers;
}

export function quotedSources(text: string, markers: Markers, runId: string, events: ExecutionEvent[]) {
  const sources = collectCitationSources(events.filter(event => event.run_id === runId));
  const chars = Array.from(text);
  const rows = new Set<CitationSource>();
  // Only links inserted at these exact Markdown offsets may open a record.
  // User-authored links, including lookalike fragment URLs, stay inert.
  const links = new Map<number, CitationSource>();
  let markdown = "";
  let cursor = 0;
  let missing = false;
  for (const marker of markers) {
    markdown += chars.slice(cursor, marker.start).join("");
    const source = resolveCitationSource("alcuin-citation:" + marker.citation_id, sources);
    if (source && (source.kind === "knowledge" || source.kind === "web" || source.kind === "attachment")) {
      rows.add(source);
      links.set(markdown.length, source);
      markdown += `[${source.number}](#quoted-source-${source.number})`;
    } else {
      missing = true;
    }
    cursor = marker.end;
  }
  return { markdown: markdown + chars.slice(cursor).join(""), links, sources: [...rows], missing };
}
