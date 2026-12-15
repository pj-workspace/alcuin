import { fromMarkdown } from "mdast-util-from-markdown";
import type { ExecutionEvent } from "@alcuin/contracts";
import { displayCitations } from "./citation-selection.ts";
import { sourceSelectionMap } from "../message-source-selection.ts";

import { citationIdFromHref, citationPageLabel, collectCitationSources, isInternalCitationUrl, resolveCitationSource, type CitationSource } from "./citation-model.ts";

type MarkdownNode = {
  type: string;
  value?: string;
  identifier?: string;
  url?: string;
  children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
type Edit = { start: number; end: number; text: string };
type Reference = { start: number; end: number; href: string; label?: string };

function escapeLabel(value: string): string {
  return value.replace(/[\\`*{}\[\]<>_!|]/g, "\\$&").replace(/[\r\n]+/g, " ");
}

// Literal text in a blockquote must survive block and inline Markdown parsing.
function quotedExcerptLine(line: string): string {
  return escapeLabel(line)
    .replace(/&(?=#?[a-zA-Z0-9]+;)/g, "\\&")
    .replace(/^( {0,3})([#=+~-])/, "$1\\$2")
    .replace(/^( {0,3}\d{1,9})([.)])(?=\s|$)/, "$1\\$2")
    .replace(/^[ \t]+|[ \t]+$/g, (spaces) => Array.from(spaces, (space) => `&#${space.charCodeAt(0)};`).join(""));
}

function plainText(node: MarkdownNode): string {
  if ("value" in node && typeof node.value === "string") return node.value;
  return node.children?.map(plainText).join("") ?? "";
}

function referencesInMarkdown(content: string): { references: Reference[]; definitions: Edit[] } {
  const tree = fromMarkdown(content);
  const references: Reference[] = [];
  const definitions: Edit[] = [];
  const definitionsById = new Map<string, string>();
  function collectDefinitions(node: MarkdownNode) {
    if (node.type === "definition" && node.identifier && node.url && !definitionsById.has(node.identifier)) definitionsById.set(node.identifier, node.url);
    if (node.children) for (const child of node.children) collectDefinitions(child);
  }
  collectDefinitions(tree);

  function visit(node: MarkdownNode) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined || ["code", "inlineCode", "html"].includes(node.type)) return;
    if (node.type === "definition") {
      if (node.url && (citationIdFromHref(node.url) || isInternalCitationUrl(node.url))) definitions.push({ start, end, text: "" });
      return;
    }
    if (["link", "linkReference", "image", "imageReference"].includes(node.type)) {
      const href = node.url ?? definitionsById.get(node.identifier ?? "");
      if (href && (citationIdFromHref(href) || isInternalCitationUrl(href))) references.push({ start, end, href, label: plainText(node) });
      return;
    }
    if (node.type === "text") {
      // Source offsets, rather than decoded node text, preserve escapes and all other formatting.
      const raw = content.slice(start, end);
      for (const match of raw.matchAll(/\[\[cite:([a-zA-Z0-9_-]{1,128})\]\]/g)) {
        const offset = match.index!;
        let backslashes = 0;
        for (let index = offset - 1; index >= 0 && raw[index] === "\\"; index--) backslashes++;
        if (backslashes % 2) continue;
        references.push({ start: start + offset, end: start + offset + match[0].length, href: `alcuin-citation:${match[1]}` });
      }
      return;
    }
    if (node.children) for (const child of node.children) visit(child);
  }
  visit(tree);
  return { references, definitions };
}

// The picker displays a short citation number. Its two edges still identify
// the entire saved marker, including after CRLF and non-BMP characters.
export function replyPickerSource(content: string, sources: CitationSource[], zh: boolean) {
  const raw = sourceSelectionMap("", "", content);
  if (!raw.text.includes("[[cite:")) return raw;
  const spans = referencesInMarkdown(raw.text).references.filter(marker => marker.label === undefined);
  return displayCitations(raw, spans, sources, zh);
}

// The collapsed preview is plain text. Keep the original source for range
// checks and the expanded view, especially for code and partial selections.
export function replyExcerptPreview(content: string): string {
  const references = content.includes("[[cite:") ? referencesInMarkdown(content).references : [];
  let copy = content;
  for (const { start, end, label } of references.reverse()) {
    copy = copy.slice(0, start) + (label ?? "") + copy.slice(end);
  }
  const plain = fromMarkdown(copy).children.map(plainText).join(" ").trim();
  return plain || content;
}

function isPrivateSource(source: CitationSource): boolean {
  return source.kind === "answer_quote" || source.kind === "human_answer";
}

function privateSourceLabel(source: CitationSource, zh: boolean): string | undefined {
  if (source.kind === "answer_quote") return zh ? "回答时引用的 AI 回复" : "AI reply quoted with the answer";
  if (source.kind === "human_answer") return zh ? "已确认的回答" : "Confirmed answer";
}

function portableSource(href: string, sources: CitationSource[]): CitationSource | null {
  const source = resolveCitationSource(href, sources);
  if (source && isPrivateSource(source)) return { ...source, url: null };
  if (source && (source.kind === "attachment") !== source.locator.startsWith("attachment://")) return null;
  if (source && (source.kind === "conversation_message") !== source.locator.startsWith("conversation://")) return null;
  return source;
}

export function hasUnresolvedPortableCitations(content: string, sources: CitationSource[]): boolean {
  return referencesInMarkdown(content).references.some((reference) => !portableSource(reference.href, sources));
}

/** A single-step preview uses local numbers. Only the downloaded document can
 * number the sources across all steps. No source excerpts or private locators. */
export function stepReportPreview(content: string, sources: CitationSource[], zh: boolean) {
  const { references, definitions } = referencesInMarkdown(content);
  const used = new Map<string, number>();
  const cited: { title: string; url: string | null; detail: string }[] = [];
  const edits = references.map(({ start, end, href, label }) => {
    const source = portableSource(href, sources);
    if (!source) return { start, end, text: zh ? "（来源无法核对）" : " (source unavailable)" };
    const privateLabel = privateSourceLabel(source, zh);
    if (!used.has(source.key)) {
      used.set(source.key, used.size + 1);
      const title = privateLabel ?? (source.kind === "conversation_message" ? (zh ? "此前的对话" : "Earlier conversation")
        : source.title && source.title !== source.locator ? source.title
        : source.publisher || (zh ? "引用来源" : "Source"));
      const url = source.kind === "web" ? source.url : null;
      const detail = privateLabel ? "" : url ? new URL(url).hostname : citationPageLabel(source, zh);
      cited.push({ title, url, detail: title !== detail ? detail : "" });
    }
    const name = label && !privateLabel && !isInternalCitationUrl(label) &&
      !source.ids.includes(label) ? escapeLabel(label) + " " : "";
    return { start, end, text: name + "\\[" + used.get(source.key) + "\\]" };
  });
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of [...edits, ...definitions].sort((a, b) => a.start - b.start)) {
    parts.push(content.slice(cursor, edit.start), edit.text);
    cursor = edit.end;
  }
  parts.push(content.slice(cursor));
  return { markdown: parts.join(""), cited };
}

/** Resolve evidence only for the copied Run; an unavailable history is not fabricated. */
export async function resolvePortableCitationMarkdown({ content, events, runId, locale = "en", loadSources }: {
  content: string;
  events: readonly ExecutionEvent[];
  runId?: string | null;
  locale?: "en" | "zh";
  loadSources?: (runId: string) => Promise<ExecutionEvent[]>;
}): Promise<string> {
  const scoped = events.filter((event) => Boolean(runId) && event.run_id === runId);
  let sources = collectCitationSources(scoped);
  if (runId && loadSources && hasUnresolvedPortableCitations(content, sources)) {
    try {
      const history = (await loadSources(runId)).filter((event) => event.run_id === runId);
      sources = collectCitationSources([...scoped, ...history]);
    } catch {
      // Preserve the response while making missing evidence explicit in its portable form.
    }
  }
  return portableCitationMarkdown(content, sources, locale);
}

/** Replace only real citation syntax, preserving authored Markdown and code samples byte-for-byte. */
export function portableCitationMarkdown(content: string, sources: CitationSource[], locale: "en" | "zh" = "en"): string {
  const { references, definitions } = referencesInMarkdown(content);
  if (!references.length && !definitions.length) return content;
  const used = new Map<string, CitationSource>();
  const edits: Edit[] = [...definitions];
  for (const reference of references) {
    const source = portableSource(reference.href, sources);
    const hideLabel = (source && isPrivateSource(source)) ||
      reference.href.startsWith("answer://") || reference.href.startsWith("conversation://answer-quote/");
    const label = !hideLabel && reference.label && !isInternalCitationUrl(reference.label) &&
      !source?.ids.includes(reference.label) ? escapeLabel(reference.label) : undefined;
    let replacement: string;
    if (!source) {
      replacement = locale === "zh" ? "（引用来源未核验）" : "(unverified source)";
      if (label && !/^s[1-9][0-9]*$/.test(label)) replacement = `${label} ${replacement}`;
    } else if (source.url) {
      replacement = `[${label || source.number}](<${source.url.replace(/</g, "%3C").replace(/>/g, "%3E")}>)`;
    } else {
      const marker = locale === "zh" ? `（来源 ${source.number}）` : `(source ${source.number})`;
      replacement = label ? `${label} ${marker}` : marker;
    }
    if (source) used.set(source.key, source);
    edits.push({ start: reference.start, end: reference.end, text: replacement });
  }
  let result = content;
  for (const edit of edits.sort((left, right) => right.start - left.start)) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  const usedSources = [...used.values()];
  const includeExcerpts = usedSources.some((source) => source.reused);
  const excerptNotes = usedSources.filter((source) => !source.url || includeExcerpts);
  if (excerptNotes.length) {
    const notes = excerptNotes.sort((a, b) => a.number - b.number).map((source) => {
      const privateLabel = privateSourceLabel(source, locale === "zh");
      if (privateLabel) return `${locale === "zh" ? "来源" : "Source"} ${source.number}: ${privateLabel}`;
      const conversation = source.kind === "conversation_message";
      const role = source.messageReference?.role;
      const messageRole = role === "user" ? (locale === "zh" ? "用户" : "User") : role === "assistant" ? (locale === "zh" ? "助手" : "Assistant") : "";
      const location = conversation ? [messageRole, source.messageCreatedAt ?? ""].filter(Boolean).map(escapeLabel).join(" · ") : [
        source.kind === "attachment" ? (locale === "zh" ? "对话文件" : "Conversation file") : source.kind === "knowledge" ? locale === "zh" ? "知识库" : "Knowledge" : source.publisher,
        source.reused ? source.retrievedAt : "",
        source.kind === "attachment" ? citationPageLabel(source, locale === "zh") : source.pageNumber !== null ? `${locale === "zh" ? "页" : "Page"} ${source.pageNumber}` : "",
        source.chunkIndex !== null ? `${locale === "zh" ? "片段" : "Passage"} ${source.chunkIndex + 1}` : "",
      ].filter(Boolean).map(escapeLabel).join(" · ");
      // Opaque/unsafe locators are not useful portable titles and may contain private identifiers.
      const title = escapeLabel(source.title && source.title !== source.locator ? source.title : locale === "zh" ? "未命名来源" : "Untitled source");
      const excerpt = source.snippet ? `\n\n${source.snippet.split(/\r?\n/).map((line) => `> ${source.kind === "attachment" || conversation ? quotedExcerptLine(line) : escapeLabel(line)}`).join("\n")}` : "";
      return `${locale === "zh" ? "来源" : "Source"} ${source.number}: ${title}${location ? ` — ${location}` : ""}${excerpt}`;
    });
    const heading = excerptNotes.every(isPrivateSource)
      ? (locale === "zh" ? "引用来源" : "Sources")
      : usedSources.some((source) => source.kind === "attachment" || source.kind === "conversation_message")
      ? (locale === "zh" ? "引用来源（已保存的摘录）" : "Sources (saved excerpts)")
      : (locale === "zh" ? "引用来源（保存的检索摘录）" : "Sources (saved retrieval excerpts)");
    result = `${result.trimEnd()}\n\n---\n\n${heading}\n\n${notes.join("\n\n")}`;
  }
  return result;
}
