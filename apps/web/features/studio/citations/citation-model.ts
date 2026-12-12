import type { CitationReferenceMessagePart, CitationReferencePointer, ExecutionEvent, MessageReferencePointer } from "@alcuin/contracts";
import type { QuestionRecord } from "../questions/question-model.ts";

export type AnswerReference = {
  threadId: string; runId: string; inputId: string; question: string; answeredAt: string;
  truncated?: boolean;
  original?: CitationReferencePointer;
};

export type AnswerQuoteReference = Pick<AnswerReference, "threadId" | "runId" | "inputId">;

export interface CitationSource {
  key: string;
  number: number;
  ids: string[];
  title: string;
  publisher: string;
  locator: string;
  url: string | null;
  snippet: string | null;
  kind: "web" | "knowledge" | "attachment" | "conversation_message" | "human_answer" | "answer_quote" | "other";
  answerReference?: AnswerReference;
  quoteReference?: AnswerQuoteReference;
  messageReference?: MessageReferencePointer;
  messageCreatedAt?: string;
  documentId: string | null;
  sourceId: string | null;
  chunkIndex: number | null;
  pageNumber: number | null;
  pageEnd?: number | null;
  runId: string;
  eventId: string;
  retrievedAt: string;
  reused: boolean;
}

export function isInternalCitationUrl(value: string): boolean {
  return value.startsWith("answer://") || value.startsWith("knowledge://") || value.startsWith("attachment://") || value.startsWith("conversation://");
}

export function safeSourceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return /^(https?:)$/.test(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function canonicalLocator(value: string): string {
  const safe = safeSourceUrl(value);
  if (!safe) return value.trim();
  const url = new URL(safe);
  // Fragments target passages of the same page; query strings may identify different documents.
  url.hash = "";
  return url.href;
}

function nonempty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

export function attachmentPages(meta: Record<string, unknown>) {
  const start = integer(meta.page_start ?? meta.page_number ?? meta.page);
  const end = integer(meta.page_end);
  return { pageNumber: start && start > 0 ? start : null, pageEnd: start && end && end > start ? end : null };
}

export function citationPageLabel(source: Pick<CitationSource, "pageNumber" | "pageEnd">, zh: boolean) {
  const { pageNumber, pageEnd } = source;
  if (pageNumber === null) return "";
  const range = pageEnd ? `${pageNumber}–${pageEnd}` : String(pageNumber);
  return zh ? `第 ${range} 页` : `${pageEnd ? "Pages" : "Page"} ${range}`;
}

function conversationPointer(meta: Record<string, unknown>, locator: string): MessageReferencePointer | undefined {
  const { thread_id, run_id, role, start, end } = meta;
  if (meta.kind !== "conversation_message" || typeof thread_id !== "string" || typeof run_id !== "string" ||
      !thread_id || !run_id || (role !== "user" && role !== "assistant") ||
      typeof start !== "number" || !Number.isSafeInteger(start) || start < 0 ||
      typeof end !== "number" || !Number.isSafeInteger(end) || end <= start || end - start > 1200) return;
  const parts = /^conversation:\/\/([^/]+)\/([^/]+)\/(user|assistant)\/(\d+)-(\d+)$/.exec(locator);
  if (!parts || parts[3] !== role || Number(parts[4]) !== start || Number(parts[5]) !== end) return;
  try {
    if (decodeURIComponent(parts[1]) !== thread_id || decodeURIComponent(parts[2]) !== run_id) return;
  } catch { return; }
  return { thread_id, run_id, role, start, end };
}

export function isHumanAnswerCitation(meta: Record<string, unknown>, locator: string) {
  return meta.kind === "human_answer" || locator.startsWith("answer://");
}

export function scopeAnswerEvidence(source: CitationSource, threadId: string | null): CitationSource {
  if (source.kind === "answer_quote") {
    return threadId && source.quoteReference?.threadId === threadId ? source
      : { ...source, quoteReference: undefined, locator: "" };
  }
  if (source.kind !== "human_answer" || (threadId && source.answerReference?.threadId === threadId)) return source;
  return { ...source, answerReference: undefined, title: "", snippet: null };
}

// The public event identifies only the answering input. Even a malformed
// private source must never fall back to a clickable website or a raw snippet.
function quoteReference(meta: Record<string, unknown>, payload: Record<string, unknown>, runId: string) {
  const { thread_id, run_id, input_id } = meta;
  if (payload.source !== "answer_quote" || meta.kind !== "answer_quote" || run_id !== runId ||
      Object.keys(meta).some(key => !["kind", "thread_id", "run_id", "input_id"].includes(key)) ||
      typeof thread_id !== "string" || typeof input_id !== "string" ||
      [thread_id, runId, input_id].some(id => !id || id.length > 512 || /[\s/?#]/u.test(id)) ||
      "tool" in payload || "call_id" in payload || "source_run_id" in payload || "source_event_id" in payload ||
      (payload.snippet != null && payload.snippet !== "") || typeof payload.locator !== "string" ||
      typeof payload.citation_id !== "string" || !/^s[1-9]\d*$/.test(payload.citation_id)) return;
  const parts = /^conversation:\/\/answer-quote\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(payload.locator);
  try {
    if (parts && [thread_id, runId, input_id].every((id, i) => decodeURIComponent(parts[i + 1]) === id)) {
      return { threadId: thread_id, runId, inputId: input_id };
    }
  } catch { return; }
}

function answerPointer(meta: Record<string, unknown>, locator: string): CitationSource["answerReference"] {
  const { thread_id, run_id, input_id, question, answered_at } = meta;
  if (meta.kind !== "human_answer" || typeof thread_id !== "string" || typeof run_id !== "string" ||
      typeof input_id !== "string" || typeof question !== "string" || !question.trim() ||
      typeof answered_at !== "string" || !Number.isFinite(Date.parse(answered_at))) return;
  const ids = [thread_id, run_id, input_id];
  const segments = /^answer:\/\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(locator);
  if (!segments || ids.some(id => !id || /[\s/?#]/.test(id))) return;
  try {
    if (!ids.every((id, index) => decodeURIComponent(segments[index + 1]!) === id)) return;
  } catch { return; }
  let original: CitationReferencePointer | undefined;
  if ("original_run_id" in meta || "original_event_id" in meta) {
    const { original_run_id, original_event_id } = meta;
    if (typeof original_run_id !== "string" || !original_run_id || original_run_id === run_id ||
        typeof original_event_id !== "string" || !original_event_id || /[\s/?#]/.test(original_run_id + original_event_id)) return;
    original = { run_id: original_run_id, event_id: original_event_id };
  }
  return { threadId: thread_id, runId: run_id, inputId: input_id, question, answeredAt: answered_at,
    ...(original ? { original } : {}),
    ...(meta.truncated === true ? { truncated: true } : {}) };
}

/** A saved answer can be displayed only in the conversation that collected it. */
export function savedAnswer(ref: CitationReferenceMessagePart, threadId: string | null) {
  const answer = answerPointer(ref.metadata, ref.locator);
  if (answer && answer.threadId === threadId && ref.source === "human_answer" && ref.snippet.trim()) return answer;
}

/** Only the turn that recorded the answer can supply its shortcut. */
export function ownAnswerSource(events: ExecutionEvent[], threadId: string, runId: string, inputId: string, text: string) {
  const matches = events.filter(event => event.type === "citation.created" && event.run_id === runId &&
    event.payload.metadata?.kind === "human_answer" && event.payload.metadata.input_id === inputId);
  if (matches.length !== 1) return;
  const [event] = matches;
  if (!event.id || event.payload.source !== "human_answer" || "tool" in event.payload || "call_id" in event.payload
    || "source_run_id" in event.payload || "source_event_id" in event.payload) return;
  const [source] = collectCitationSources(matches);
  const answer = source.answerReference;
  if (!answer || answer.threadId !== threadId || answer.runId !== runId) return;
  const chars = Array.from(text);
  if (source.snippet !== chars.slice(0, 1200).join("")) return;
  if (chars.length > 1200) return { ...source, answerReference: { ...answer, truncated: true } };
  return source;
}

export function receiptSource(record: QuestionRecord, events: ExecutionEvent[], threadId: string | null, runId: string | null) {
  if (!threadId || !runId || record.state !== "answered" || !record.answer?.trim() || !record.answeredAt) return;
  const source = ownAnswerSource(events, threadId, runId, record.id, record.answer);
  const answer = source?.answerReference;
  if (answer && !answer.original && answer.question === record.question && answer.answeredAt === record.answeredAt) return source;
}

/** IDs belong to this run's persisted source events, never to model-created numbering. */
export function collectCitationSources(events: ExecutionEvent[]): CitationSource[] {
  const sources: CitationSource[] = [];
  const seenEvents = new Set<string>();
  const seenSources = new Map<string, CitationSource[]>();
  const usedKeys = new Set<string>();
  for (const event of events.filter((event) => event.type === "citation.created").sort((left, right) => left.sequence - right.sequence)) {
    if (seenEvents.has(event.id)) continue;
    seenEvents.add(event.id);
    const payload = event.payload as Record<string, unknown>;
    const meta = payload.metadata && typeof payload.metadata === "object"
      ? payload.metadata as Record<string, unknown> : {};
    const locator = nonempty(payload.locator) ?? "";
    const key = locator ? canonicalLocator(locator) : `event:${event.id}`;
    const id = nonempty(payload.citation_id);
    const answer = isHumanAnswerCitation(meta, locator);
    const answerReference = answer ? answerPointer(meta, locator) : undefined;
    const messageReference = answer ? undefined : conversationPointer(meta, locator);
    if (meta.kind === "answer_quote" || payload.source === "answer_quote" ||
        (!messageReference && /^conversation:\/\/answer-quote\//i.test(locator))) {
      const pointer = quoteReference(meta, payload, event.run_id);
      sources.push({
        key: "quote:" + event.id, number: sources.length + 1, ids: id ? [id] : [],
        kind: "answer_quote", quoteReference: pointer, title: "", publisher: "", snippet: null,
        locator: pointer ? locator : "", url: null, documentId: null, sourceId: null, chunkIndex: null,
        pageNumber: null, runId: event.run_id, eventId: event.id, retrievedAt: event.timestamp, reused: false,
      });
      continue;
    }
    const snippet = (answer || messageReference) && typeof payload.snippet === "string" ? payload.snippet : nonempty(payload.snippet);
    const originalRun = nonempty(payload.source_run_id);
    const originalEvent = nonempty(payload.source_event_id);
    const reused = Boolean(originalRun && originalEvent);
    // Ordinary results may repeat, but a selected snapshot belongs to one original retrieval.
    const attachment = meta.kind === "attachment";
    const identity = JSON.stringify([key, originalRun, originalEvent, ...(answer ? ["answer", answerReference ?? null] : attachment ? ["attachment", meta.attachment_id] : [])]);
    const candidates = seenSources.get(identity) ?? [];
    const previous = candidates.find((source) => !snippet || !source.snippet || source.snippet === snippet);
    const originalTime = reused ? nonempty(payload.retrieved_at) : null;
    if (previous) {
      if (id && !previous.ids.includes(id)) previous.ids.push(id);
      if (!previous.snippet && snippet) {
        previous.snippet = snippet;
        previous.eventId = event.id;
        previous.runId = event.run_id;
        previous.retrievedAt = originalTime ?? event.timestamp;
        previous.reused = reused;
      }
      continue;
    }
    const knowledge = meta.kind === "knowledge" || locator.startsWith("knowledge://");
    const url = answer || attachment || messageReference ? null : safeSourceUrl(knowledge ? meta.source_uri : locator);
    // A web provider can put its search engine in "source". The locator identifies the site.
    const website = url ? new URL(url).hostname : "";
    const sourceName = nonempty(payload.source) ?? "";
    const publisher = knowledge ? sourceName || website : website || sourceName;
    const source: CitationSource = {
      key: usedKeys.has(key) ? `event:${event.id}` : key,
      number: sources.length + 1,
      ids: id ? [id] : [],
      title: answer ? answerReference?.question ?? "" : attachment ? nonempty(meta.filename) ?? nonempty(payload.label) ?? "" : nonempty(payload.label) ?? (publisher || locator),
      publisher: answer || attachment || messageReference ? "" : publisher,
      locator,
      url,
      snippet,
      ...(messageReference ? { messageReference, messageCreatedAt: nonempty(meta.message_created_at) ?? undefined } : {}),
      ...(answerReference ? { answerReference } : {}),
      kind: answer ? "human_answer" : messageReference ? "conversation_message" : attachment ? "attachment" : knowledge ? "knowledge" : url ? "web" : "other",
      sourceId: nonempty(meta.source_id),
      documentId: nonempty(meta.document_id),
      chunkIndex: integer(meta.chunk_index),
      ...(attachment ? attachmentPages(meta) : { pageNumber: integer(meta.page_number) ?? integer(meta.page) }),
      runId: event.run_id,
      eventId: event.id,
      retrievedAt: originalTime ?? event.timestamp,
      reused,
    };
    sources.push(source);
    usedKeys.add(key);
    candidates.push(source);
    seenSources.set(identity, candidates);
  }
  return sources;
}

/** Per-view cache for immutable event snapshots; unrelated deltas never change sources. */
export function createCitationSourceSelector() {
  let previous: ExecutionEvent[] = [];
  let sources: CitationSource[] = [];
  return (...batches: readonly ExecutionEvent[][]): CitationSource[] => {
    const citations: ExecutionEvent[] = [];
    for (const events of batches) {
      for (const event of events) if (event.type === "citation.created") citations.push(event);
    }
    if (citations.length === previous.length && citations.every((event, index) => event === previous[index])) return sources;
    previous = citations;
    sources = collectCitationSources(citations);
    return sources;
  };
}

export function citationIdFromHref(href: string): string | null {
  const match = /^(?:alcuin-citation:|#alcuin-citation-)([a-zA-Z0-9_-]{1,128})$/.exec(href);
  return match?.[1] ?? null;
}

export function resolveCitationSource(href: string, sources: CitationSource[]): CitationSource | null {
  const id = citationIdFromHref(href);
  if (id) {
    const matches = sources.filter((source) => source.ids.includes(id));
    // An ambiguous backend ID must never point confidently at the wrong source.
    return matches.length === 1 ? matches[0] : null;
  }
  if (!safeSourceUrl(href) && !isInternalCitationUrl(href)) return null;
  const locator = canonicalLocator(href);
  const matches = sources.filter((source) => canonicalLocator(source.locator) === locator);
  return matches.length === 1 ? matches[0] : null;
}

type MarkdownPoint = { line: number; column: number; offset?: number };
export interface CitationMarkdownNode {
  position?: { start: MarkdownPoint; end: MarkdownPoint };
  type: string;
  value?: string;
  url?: string;
  children?: CitationMarkdownNode[];
  data?: { hName: string; hProperties: Record<string, string> };
}

/** Transform text nodes only: Markdown links, fenced code and inline code stay untouched. */
export function remarkCitationMarkers() {
  return (tree: CitationMarkdownNode, file?: { value: unknown }) => {
    function walk(node: CitationMarkdownNode) {
      if (!node.children || ["code", "inlineCode", "link", "linkReference", "html"].includes(node.type)) return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || !child.value) { walk(child); return [child]; }
        const tokens: CitationMarkdownNode[] = [];
        const pattern = /\[\[cite:([a-zA-Z0-9_-]{1,128})\]\]/g;
        let cursor = 0;
        const original = child.value;
        const position = child.position;
        const base = position?.start.offset;
        let point = position?.start;
        let consumed = 0;
        function advance(to: number) {
          if (!point || base === undefined) return;
          const lines = original.slice(consumed, to).split(/\r\n|\r|\n/);
          consumed = to;
          point = { line: point.line + lines.length - 1, column: (lines.length === 1 ? point.column : 1) + lines[lines.length - 1]!.length, offset: base + to };
          return point;
        }
        let canPreservePosition: boolean | undefined;
        function textNode(from: number, to: number): CitationMarkdownNode {
          canPreservePosition ??= base !== undefined && typeof file?.value === "string" &&
            file.value.slice(base, position?.end.offset) === original;
          const start = canPreservePosition && advance(from);
          const end = canPreservePosition && advance(to);
          return { type: "text", value: original.slice(from, to), ...(start && end ? { position: { start, end } } : {}) };
        }
        for (const match of child.value.matchAll(pattern)) {
          const index = match.index!;
          if (index > cursor) tokens.push(textNode(cursor, index));
          const link = { type: "link", url: `#alcuin-citation-${match[1]}`, children: [{ type: "text", value: match[1] }] };
          cursor = index + match[0].length;
          const suffix = /^[。！？]+[”’」』）】]*/u.exec(original.slice(cursor))?.[0];
          if (suffix) {
            tokens.push({ type: "citationSuffix", data: { hName: "span", hProperties: { "data-citation-suffix": "" } },
              children: [link, textNode(cursor, cursor + suffix.length)] });
            cursor += suffix.length;
          } else {
            tokens.push(link);
          }
        }
        if (!tokens.length) return [child];
        if (cursor < child.value.length) tokens.push(textNode(cursor, original.length));
        return tokens;
      });
    }
    walk(tree);
  };
}
