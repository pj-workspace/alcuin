import { markdownQuoteRanges } from "@/shared/lib/markdown-dom-range";
import type { MessageReferencePointer, MessageSearchHit } from "@alcuin/contracts";

type SelectedMessage = Pick<MessageSearchHit, "thread_id" | "run_id" | "role">;
let lastMatch: { message: SelectedMessage; query: string } | null = null;

// Keep the phrase out of URLs, history and persistent storage.
export function rememberMessageMatch({ thread_id, run_id, role }: SelectedMessage, query: string) {
  lastMatch = { message: { thread_id, run_id, role }, query: query.trim() };
}

export function takeMessageMatch(threadId: string, runId: string, role: SelectedMessage["role"]) {
  const match = lastMatch;
  lastMatch = null;
  return match?.message.thread_id === threadId && match.message.run_id === runId && match.message.role === role
    ? match.query : "";
}

export function matchedWords(article: HTMLElement, role: SelectedMessage["role"], phrase: string): Range | null {
  const body = article.querySelector(role === "user" ? ".user-message > p" : ".citation-response > .markdown-content");
  if (!phrase || !body) return null;
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  const text = nodes.map(node => node.data).join("");
  const literal = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = new RegExp(literal, "iu").exec(text);
  if (!found) return null;
  const range = document.createRange();
  const end = found.index + found[0].length;
  let offset = 0;
  for (const node of nodes) {
    const next = offset + node.length;
    if (offset <= found.index && found.index < next) range.setStart(node, found.index - offset);
    if (offset < end && end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export type MessageReturnLocation = {
  threadId: string;
  runId: string;
  speaker: "user" | "assistant";
  citation?: { id: string; occurrence: number };
};

export type QuestionReturnLocation = { threadId: string; runId: string; inputId: string };

export function messageReferenceHref(pointer: MessageReferencePointer, returnTo?: MessageReturnLocation | QuestionReturnLocation) {
  const params = new URLSearchParams({
    thread: pointer.thread_id, run: pointer.run_id, speaker: pointer.role,
    start: String(pointer.start), end: String(pointer.end),
  });
  if (returnTo && "inputId" in returnTo) {
    if (pointer.role === "assistant" && pointer.thread_id === returnTo.threadId && pointer.run_id !== returnTo.runId) {
      params.set("fromThread", returnTo.threadId);
      params.set("fromRun", returnTo.runId);
      params.set("fromQuestion", returnTo.inputId);
    }
  } else if (returnTo) {
    params.set("fromThread", returnTo.threadId);
    params.set("fromRun", returnTo.runId);
    params.set("fromSpeaker", returnTo.speaker);
    if (returnTo.citation) {
      params.set("fromCite", returnTo.citation.id);
      params.set("fromOccurrence", String(returnTo.citation.occurrence));
    }
  }
  return `/studio?${params}`;
}

export function messageReturnHref(location: MessageReturnLocation | QuestionReturnLocation) {
  if ("inputId" in location) {
    return "/studio?" + new URLSearchParams({ thread: location.threadId, run: location.runId, question: location.inputId });
  }
  const params = new URLSearchParams({ thread: location.threadId, run: location.runId, speaker: location.speaker });
  if (location.citation) {
    params.set("cite", location.citation.id);
    params.set("occurrence", String(location.citation.occurrence));
  }
  return `/studio?${params}`;
}

export function quotedWords(article: HTMLElement, role: SelectedMessage["role"], raw: string, start: number, end: number) {
  // Server positions count Unicode code points; DOM Range uses UTF-16 offsets.
  let from = -1, to = -1, position = 0, utf16 = 0;
  for (const char of raw) {
    if (position === start) from = utf16;
    utf16 += char.length;
    if (++position === end) { to = utf16; break; }
  }
  if (from < 0 || to <= from) return [];
  if (role === "assistant") {
    const markdown = article.querySelector(".citation-response > .markdown-content");
    return markdown ? markdownQuoteRanges(markdown, raw, from, to) : [];
  }
  const text = article.querySelector(".user-message > p")?.firstChild;
  if (text?.nodeType !== Node.TEXT_NODE || text.textContent !== raw) return [];
  const range = document.createRange();
  range.setStart(text, from);
  range.setEnd(text, to);
  return [range];
}

export type ReadingPosition = {
  threadId: string; scrollTop: number; runId?: string; offset?: number;
  blockStart?: number; blockOffset?: number;
};

export function captureChatPosition(threadId: string | null, timeline = document.querySelector<HTMLElement>(".conversation-scroll")): ReadingPosition | undefined {
  if (!threadId || timeline?.dataset.threadId !== threadId || !timeline.clientHeight) return;
  const bounds = timeline.getBoundingClientRect();
  const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + 24);
  const turn = hit?.closest<HTMLElement>(".conversation-turn[data-run-id]");
  const block = hit?.closest<HTMLElement>(".assistant-output .markdown-answer [data-source-start]");
  return { threadId, scrollTop: timeline.scrollTop, ...(turn && timeline.contains(turn) ? {
    runId: turn.dataset.runId, offset: turn.getBoundingClientRect().top - bounds.top,
    ...(block && turn.contains(block) ? { blockStart: Number(block.dataset.sourceStart), blockOffset: block.getBoundingClientRect().top - bounds.top } : {}),
  } : {}) };
}

export function restoreChatPosition(timeline: HTMLElement, position: ReadingPosition) {
  if (timeline.dataset.threadId !== position.threadId) return;
  const turn = position.runId ? timeline.querySelector<HTMLElement>(`.conversation-turn[data-run-id="${CSS.escape(position.runId)}"]`) : null;
  const block = turn && Number.isSafeInteger(position.blockStart)
    ? turn.querySelector<HTMLElement>(`.assistant-output .markdown-answer [data-source-start="${position.blockStart}"]`) : null;
  const anchor = block ?? turn;
  const offset = block ? position.blockOffset : position.offset;
  const top = anchor && offset !== undefined
    ? timeline.scrollTop + anchor.getBoundingClientRect().top - timeline.getBoundingClientRect().top - offset
    : position.scrollTop;
  const target = Math.max(0, Math.min(top, timeline.scrollHeight - timeline.clientHeight));
  if (Math.abs(timeline.scrollTop - target) <= 1) return false;
  timeline.scrollTo({ top: target, behavior: "instant" });
  return true;
}
