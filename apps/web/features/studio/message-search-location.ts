import type { MessageSearchHit } from "@alcuin/contracts";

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
