type Span = { start: number; end: number };
export type ReplyChange = { before: Span; after: Span };

type Token = { text: string; start: number };

// Keep the grapheme and Latin word rules of artifacts/rewrite-diff. Offsets
// always refer to the original UTF-16 text, even across whitespace runs.
function tokenize(text: string, segmenter: Intl.Segmenter) {
  const tokens: Token[] = [];
  let inWord = false;
  for (const { segment, index } of segmenter.segment(text)) {
    const word = /^[\p{Script=Latin}\p{M}\p{N}]+$/u.test(segment);
    const previous = tokens.at(-1);
    if (word && inWord && previous) previous.text += segment;
    else if (segment.trim()) tokens.push({ text: segment, start: index });
    else if (previous?.text !== " ") tokens.push({ text: " ", start: index });
    inWord = word;
  }
  return tokens;
}

type Match = { x: number; y: number; length: number; previous?: Match };
type Path = { x: number; match: Match };

// Myers alignment. On each diagonal retain the furthest path and link its
// matching runs. A limit of 256 edits visits at most 33,152 paths, even
// when two small edits are thousands of tokens apart.
function align(left: Token[], right: Token[]): Match[] | null {
  let start = 0, endLeft = left.length, endRight = right.length;
  while (start < endLeft && start < endRight && left[start].text === right[start].text) start++;
  while (endLeft > start && endRight > start && left[endLeft - 1].text === right[endRight - 1].text) {
    endLeft--;
    endRight--;
  }
  const prefix = { x: 0, y: 0, length: start };
  const suffix = { x: endLeft, y: endRight, length: left.length - endLeft };
  if (start === endLeft || start === endRight) return [prefix, suffix];

  let paths: Path[] = [{ x: start, match: prefix }];
  for (let edits = 1; edits <= 256; edits++) {
    const next: Path[] = [];
    for (let deletes = 0; deletes <= edits; deletes++) {
      const deletion = paths[deletes - 1], insertion = paths[deletes];
      const remove = deletion && (!insertion || deletion.x >= insertion.x);
      const path = remove ? deletion : insertion;
      if (!path) continue;
      const x = path.x + (remove ? 1 : 0);
      const inserts = edits - deletes;
      const y = x + inserts - deletes;
      if (x > endLeft || y > endRight) continue;
      let length = 0;
      while (x + length < endLeft && y + length < endRight &&
          left[x + length].text === right[y + length].text) length++;
      const match = length ? { x, y, length, previous: path.match } : path.match;
      if (x + length === endLeft && y + length === endRight) {
        const runs = [suffix];
        for (let run: Match | undefined = match; run; run = run.previous) runs.push(run);
        return runs.reverse();
      }
      next[deletes] = { x: x + length, match };
    }
    paths = next;
  }
  return null;
}

function span(tokens: Token[], from: number, to: number, size: number): Span {
  if (from < to && tokens[from].text === " ") from++;
  if (from < to && tokens[to - 1].text === " ") to--;
  return { start: tokens[from]?.start ?? size, end: tokens[to]?.start ?? size };
}

/** Paired half-open ranges. An insertion or deletion leaves a caret on the other side. */
export function replyChangeSpans(before: string, after: string): ReplyChange[] {
  if (before === after || before.length + after.length > 32_768 || typeof Intl.Segmenter !== "function") return [];
  const original = before.trim().replace(/\s+/gu, " "), revised = after.trim().replace(/\s+/gu, " ");
  if (!original || !revised || original === revised) return [];

  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const left = tokenize(before, segmenter), right = tokenize(after, segmenter);
  const matches = align(left, right);
  if (!matches) return [];

  const changes: ReplyChange[] = [];
  let x = 0, y = 0, group = 0, common = "";
  for (const match of matches) {
    const a = span(left, x, match.x, before.length);
    const b = span(right, y, match.y, after.length);
    if (a.start !== a.end || b.start !== b.end) changes.push({ before: a, after: b });
    x = match.x + match.length;
    y = match.y + match.length;
    for (let i = match.x; i < x; i++) common += left[i].text;

    // A space may align inside a split word ("check list" vs "checklist").
    // Check consecutive edits separated only by whitespace as a group.
    if (match.length === 1 && left[match.x].text === " " && match !== matches.at(-1)) continue;
    const first = changes[group];
    if (first && before.slice(first.before.start, a.end).replace(/\s+/gu, "") ===
        after.slice(first.after.start, b.end).replace(/\s+/gu, "")) changes.length = group;
    group = changes.length;
  }
  return common.trim().length >= Math.max(original.length, revised.length) * 0.4 ? changes : [];
}
