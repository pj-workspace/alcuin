export type PassageRange = { start: number; end: number };

/** Blank lines separate paragraphs. All boundaries refer to the saved Markdown. */
export function markdownParagraphs(content: string): PassageRange[] {
  const paragraphs: PassageRange[] = [];
  let current: PassageRange | undefined;
  for (const line of content.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)) {
    const body = line[1]!;
    if (!body.trim()) {
      current = undefined;
      continue;
    }
    const end = line.index! + body.length;
    if (current) current.end = end;
    else {
      current = { start: line.index!, end };
      paragraphs.push(current);
    }
  }
  return paragraphs;
}

/** A textarea exposes LF-normalized UTF-16 offsets, even for CRLF source. */
export function rawTextareaRange(content: string, start: number, end: number): PassageRange | null {
  if (start < 0 || end <= start) return null;
  let raw = 0;
  let from = 0;
  for (let offset = 0; offset < end; offset++) {
    if (raw >= content.length) return null;
    if (offset === start) from = raw;
    raw += content.startsWith("\r\n", raw) ? 2 : 1;
  }
  return content.slice(from, raw).trim() ? { start: from, end: raw } : null;
}

export function isValidPassageRange(content: string, range: PassageRange): boolean {
  const { start, end } = range;
  const splitsSurrogate = (offset: number) => /[\uD800-\uDBFF]/.test(content.charAt(offset - 1))
    && /[\uDC00-\uDFFF]/.test(content.charAt(offset));
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end <= content.length
    && end > start && end - start <= 16_384 && !splitsSurrogate(start) && !splitsSurrogate(end)
    && Boolean(content.slice(start, end).trim());
}
