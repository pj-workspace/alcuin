import { fromMarkdown } from "mdast-util-from-markdown";
import { sourceSelectionMap } from "./message-source-selection.ts";

type Node = ReturnType<typeof fromMarkdown>["children"][number];
type Wrapper = { start: number; end: number };
const hidden = /\[\[cite:[a-zA-Z0-9_-]+\]\]|(?:[a-z][a-z0-9+.-]{0,20}:\/\/|alcuin-citation:|www\.)[^\s<>"，。！？；]+/gi;

// Each visible UTF-16 unit points to its own original position. The gap
// between adjacent words may contain markup on either side.
export function indexReplyText(content: string) {
  const { text: raw, offsets } = sourceSelectionMap("", "", content);
  let text = "";
  let spaced = true;
  const positions: number[] = [];
  const opening = new Map<number, Wrapper>();
  const closing = new Map<number, Wrapper>();

  function space() {
    if (spaced) return;
    spaced = true;
    positions.push(-1);
    text += " ";
  }

  function append(start: number, end: number) {
    for (let i = start; i < end; i++) {
      if (/\s/u.test(raw[i])) { space(); continue; }
      spaced = false;
      positions.push(i);
      text += raw[i];
    }
  }

  function visit(node: Node) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start === undefined || end === undefined) return;
    const first = text.length;
    if (node.type === "text") {
      let cursor = start;
      for (const token of raw.slice(start, end).matchAll(hidden)) {
        append(cursor, start + token.index);
        if (!token[0].startsWith("[[")) space();
        cursor = start + token.index + token[0].length;
      }
      append(cursor, end);
    } else if (node.type === "code" || node.type === "inlineCode") {
      // Search literal examples, excluding the fence and its language tag.
      const block = raw.slice(start, end);
      const fence = node.type === "code" ? /^(?:`{3,}|~{3,})[^\n]*\n/.exec(block) : /^`+/.exec(block);
      const begin = fence?.[0].length ?? 0;
      const stop = node.type === "inlineCode" ? block.length - begin
        : fence ? block.search(/\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/) : -1;
      append(start + begin, stop < 0 ? end : start + stop);
    } else if ("children" in node) {
      for (const child of node.children) visit(child);
    }
    if (text.length > first && ["emphasis", "strong", "inlineCode"].includes(node.type)) {
      opening.set(first, { start, end });
      closing.set(text.length, { start, end });
    }
    if (["break", "paragraph", "heading", "code"].includes(node.type)) space();
  }

  for (const child of fromMarkdown(raw).children) visit(child);

  function range(from: number, to: number) {
    let start = positions[from];
    let end = positions[to - 1] + 1;
    // Balance delimiters crossed by a phrase. For a match entirely inside
    // one formatted word, select just the word.
    const left = opening.get(from);
    const right = closing.get(to);
    if (left && end > left.end) start = left.start;
    if (right && start < right.start) end = right.end;
    return { start: offsets[start], end: offsets[end] };
  }
  return { text: text.trimEnd(), range };
}

const literal = (value: string) => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");

export function replySearchPattern(query: string) {
  const phrase = query.trim().replace(/\s+/gu, " ");
  if (!phrase) return;
  const pattern = literal(phrase);
  const all = new RegExp(pattern, "giu");
  // Inline formatting can split any pair of adjacent characters. Reject
  // impossible candidates using literal characters independent of markup.
  const units = [...phrase.replace(/ /g, "")];
  const probes = [units[0], units[Math.floor(units.length / 2)], units[units.length - 1]].map(literal);
  const possible = (raw: string) => probes.every(probe => probe.test(raw));
  return { pattern, all, possible };
}

export function createReplyRangeFinder(text: string) {
  let body: ReturnType<typeof indexReplyText> | undefined;
  return (query: string) => {
    const search = replySearchPattern(query);
    if (!search || (!body && !search.possible(text))) return [];
    const { text: visible, range } = body ??= indexReplyText(text);
    return Array.from(visible.matchAll(search.all), match => range(match.index, match.index + match[0].length));
  };
}
