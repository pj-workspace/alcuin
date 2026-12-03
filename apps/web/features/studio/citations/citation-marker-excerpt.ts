const blocks = "p, li, th, td, h1, h2, h3, h4, h5, h6, blockquote";
const contextLength = 180;
const excerptLimit = 240;
// Reserve space for an ellipsis at each edge.
const contentLimit = excerptLimit - 2;

function splitsCodePoint(text: string, offset: number) {
  return offset > 0 && offset < text.length && text.charCodeAt(offset) >= 0xdc00 &&
    text.charCodeAt(offset) <= 0xdfff && text.charCodeAt(offset - 1) >= 0xd800 &&
    text.charCodeAt(offset - 1) <= 0xdbff;
}

// Offsets describe the visible link label, or an empty span for a numbered marker.
export function excerptAt(prose: string, start: number, end: number): string {
  const left = Math.max(0, start - contextLength);
  const right = Math.min(prose.length, end + contextLength, start + contentLimit + contextLength);
  const window = prose.slice(left, right);
  const labelStart = start - left;
  const labelEnd = end - left;
  let from = 0;
  let to = window.length;
  // A period inside a decimal, URL or version number is part of the claim.
  for (const match of window.matchAll(/(?:[。！？!?]+|\.+(?=[\s"'”’）)\]]|$))["'”’」』）)\]]*/gu)) {
    const boundary = match.index + match[0].length;
    if (boundary <= labelStart) {
      if (start === end && !window.slice(boundary, labelStart).trim()) {
        to = boundary;
        break;
      }
      from = boundary;
    } else if (boundary >= labelEnd) {
      to = boundary;
      break;
    }
  }
  const sentenceStart = from;
  const sentenceEnd = to;
  if (to - from > contentLimit) {
    const leadingContext = Math.min(100, Math.max(32, Math.floor((contentLimit - (end - start)) / 2)));
    from = Math.max(from, Math.min(labelStart - leadingContext, to - contentLimit));
    to = from + contentLimit;
  }
  if (splitsCodePoint(prose, left + from)) from++;
  if (splitsCodePoint(prose, left + to)) to--;
  const text = window.slice(from, to).replace(/\s+/gu, " ").trim();
  if (!text) return "";
  return ((left > 0 && from === 0) || from > sentenceStart ? "…" : "") + text + ((right < prose.length && to === window.length) || to < sentenceEnd ? "…" : "");
}

function readBlock(block: Element) {
  let prose = "";
  const spans = new Map<Element, [number, number]>();
  function read(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) { prose += node.textContent ?? ""; return; }
    if (!(node instanceof Element)) return;
    if (node !== block && node.matches(blocks + ", .markdown-content, .citation-response")) return;
    if (node.matches(".citation-inline")) {
      const start = prose.length;
      prose += node.querySelector(".citation-link-label")?.textContent ?? "";
      spans.set(node, [start, prose.length]);
      return;
    }
    if (node.matches("br")) { prose += " "; return; }
    if (node.matches("button, [aria-hidden=true], [hidden], [data-footnote-ref], .citation-sources, pre")) return;
    node.childNodes.forEach(read);
  }
  read(block);
  return { prose, spans };
}

export function citationMarkerExcerpts(markers: Iterable<HTMLElement>): Map<HTMLElement, string> {
  const indexed = new Map<Element, ReturnType<typeof readBlock>>();
  const result = new Map<HTMLElement, string>();
  for (const marker of markers) {
    const block = marker.closest(blocks + ", .markdown-content");
    if (!block) continue;
    let index = indexed.get(block);
    if (!index) { index = readBlock(block); indexed.set(block, index); }
    const span = index.spans.get(marker);
    if (span) result.set(marker, excerptAt(index.prose, ...span));
  }
  return result;
}

export function citationMarkerExcerpt(marker: HTMLElement): string {
  return citationMarkerExcerpts([marker]).get(marker) ?? "";
}
