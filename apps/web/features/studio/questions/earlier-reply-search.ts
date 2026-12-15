import { indexReplyText, replySearchPattern } from "../reply-text-search.ts";
import type { EarlierReply } from "./earlier-reply-options.ts";

type Snippet = { before: string; match: string; after: string };
export type EarlierReplyMatch = {
  reply: EarlierReply;
  prompt: Snippet;
  preview: Snippet;
  range?: { start: number; end: number };
};

const indexed = new WeakMap<EarlierReply, { input: string; answer: string;
  prompt: string; body: ReturnType<typeof indexReplyText> }>();

function snippet(text: string, match?: RegExpMatchArray | null): Snippet {
  const start = match?.index ?? 0;
  const end = start + (match?.[0].length ?? 0);
  // Show the sentence that distinguishes this hit. For long sentences,
  // trim at a nearby word boundary and keep the matched text intact.
  let left = Math.max(0, start - 32);
  let right = Math.min(text.length, end + (match ? 56 : 80));
  const lead = text.slice(left, start);
  const lastStop = lead.match(/^.*(?:[。！？]|[.?!]\s)\s*/u);
  if (lastStop) left += lastStop[0].length;
  else if (left) left += lead.match(/^\S{1,10}\s+/u)?.[0].length ?? 0;
  const nextStop = text.slice(end, right).match(/^.*?(?:[。！？]|[.?!](?=\s|$))/u);
  if (match && nextStop) right = end + nextStop[0].length;
  return {
    before: (left && !lastStop ? "…" : "") + text.slice(left, start).replace(/^[\uDC00-\uDFFF]/u, ""),
    match: match?.[0] ?? "",
    after: text.slice(end, right).replace(/[\uD800-\uDBFF]$/u, "") + (right < text.length && !(match && nextStop) ? "…" : ""),
  };
}

export function searchEarlierReplies(
  replies: readonly EarlierReply[], query: string, zh: boolean, limit = Infinity,
): EarlierReplyMatch[] {
  const search = replySearchPattern(query);
  if (!search || limit <= 0) return [];
  const { pattern, all, possible } = search;
  const results: EarlierReplyMatch[] = [];
  for (const reply of replies) {
    if (results.length >= limit) break;
    const input = reply.input.trim() || reply.webQuery || reply.attachments[0]?.name || "";
    const answer = reply.assistantText;
    let entry = indexed.get(reply);
    if (!entry || entry.answer !== answer || entry.input !== input) {
      if (!possible(input) && !possible(answer)) continue;
      entry = { input, answer, prompt: indexReplyText(input).text, body: indexReplyText(answer) };
      indexed.set(reply, entry);
    }
    const { body } = entry;
    const question = entry.prompt.match(pattern);
    const prompt = snippet(entry.prompt || (zh ? "此前的提问" : "Earlier question"), question);
    const count = results.length;
    for (const match of body.text.matchAll(all)) {
      results.push({ reply, prompt, preview: snippet(body.text, match),
        range: body.range(match.index, match.index + match[0].length) });
      if (results.length >= limit) return results;
    }
    if (question && count === results.length) results.push({ reply, prompt, preview: snippet(body.text) });
  }
  return results;
}
