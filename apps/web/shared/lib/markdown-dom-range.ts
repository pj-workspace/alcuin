type SourceRun = { start: number; end: number; address: string };

function sourceRuns(block: Element): SourceRun[] {
  const start = Number(block.getAttribute("data-source-start"));
  const end = Number(block.getAttribute("data-source-end"));
  const encoded = block.getAttribute("data-source-runs");
  if (encoded === null) return [{ start, end, address: "0" }];
  if (!encoded) return [];
  return encoded.split(" ").map(entry => {
    const [address, from, to] = entry.split(":");
    return { address, start: start + Number(from), end: start + Number(to) };
  });
}

function textAt(block: Element, address: string): Text | null {
  let node: Node = block;
  for (const index of address.split(".")) {
    const next = node.childNodes[Number(index)];
    // A custom citation button replaces a Markdown anchor at render time.
    if (!next || (next.nodeType === 1 && (next as Element).localName === "button")) return null;
    node = next;
  }
  return node.nodeType === 3 ? node as Text : null;
}

/** Resolve literal DOM text back to its exact source occurrence within one block. */
export function markdownSourceRange(block: Element, content: string, chosen: Range): { start: number; end: number } | null {
  const literal = new Map<Node, SourceRun>();
  for (const run of sourceRuns(block)) {
    const node = textAt(block, run.address);
    const raw = content.slice(run.start, run.end);
    if (node && (node.data === raw || (block.localName === "pre" && node.data === raw + "\n"))) literal.set(node, run);
  }
  // Mobile selection handles can stop on a paragraph boundary rather than
  // inside its text node. Do not use the block's raw Markdown bounds.
  const fromBlock = chosen.startContainer === block;
  const toBlock = chosen.endContainer === block;
  const first = literal.get(fromBlock ? block.childNodes[chosen.startOffset] : chosen.startContainer);
  const last = literal.get(chosen.endContainer);
  if (!first || (!fromBlock && chosen.startOffset > first.end - first.start)) return null;
  if (!toBlock && (!last || chosen.endOffset > last.end - last.start)) return null;
  const start = first.start + (fromBlock ? 0 : chosen.startOffset);

  // Only inline formatting and exact, resolved citation tokens may bridge
  // proven text runs. Never search ahead for a matching label or source ID.
  let cursor = start;
  function verified(node: Node): boolean {
    if (!chosen.intersectsNode(node)) return true;
    if (node.nodeType === 3) {
      const run = literal.get(node);
      if (!run) return false;
      // Link destinations and HTML comments are absent from the displayed selection.
      if (run.start > cursor && !/^[*_~`\s]*$/u.test(content.slice(cursor, run.start))) return false;
      cursor = Math.max(cursor, run.end);
      return true;
    }
    if (node.nodeType !== 1) return false;
    const element = node as Element;
    if (element.localName === "button") {
      const id = element.getAttribute?.("data-citation-id");
      if (!id || !/^[a-zA-Z0-9_-]{1,128}$/.test(id) || !element.getAttribute("data-citation-event") ||
          element.getAttribute("data-citation-href") !== "#alcuin-citation-" + id) return false;
      const token = "[[cite:" + id + "]]";
      if (!content.startsWith(token, cursor)) return false;
      cursor += token.length;
      return true;
    }
    const citationSuffix = element.localName === "span" && element.getAttribute("data-citation-suffix") !== null;
    if (!citationSuffix && !["strong", "em", "del", "code", "a"].includes(element.localName)) return false;
    return Array.from(node.childNodes).every(verified);
  }
  if (!Array.from(block.childNodes).every(verified)) return null;
  const end = last ? last.start + chosen.endOffset : cursor;
  return end > start && end <= cursor ? { start, end } : null;
}

export function markdownVisibleOverlap(block: Element, start: number, end: number) {
  return sourceRuns(block).some(run => run.start < end && start < run.end &&
    (run.address === "?" || Boolean(textAt(block, run.address))));
}

export function markdownDomRange(block: Element, content: string, start: number, end: number): Range | null {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > content.length || start >= end) return null;
  const runs = sourceRuns(block);
  const first = runs.find(run => run.start <= start && start < run.end);
  const last = runs.find(run => run.start < end && end <= run.end);
  if (!first || !last) return null;
  function verifiedNode(run: SourceRun) {
    const node = textAt(block, run.address);
    const raw = content.slice(run.start, run.end);
    // Fenced code renders a final LF even when none belongs to the payload.
    return node && (node.data === raw || (block.localName === "pre" && node.data === raw + "\n")) ? node : null;
  }
  const begin = verifiedNode(first);
  const finish = verifiedNode(last);
  if (!begin || !finish) return null;
  const range = block.ownerDocument.createRange();
  range.setStart(begin, start - first.start);
  range.setEnd(finish, end - last.start);
  return range;
}

/** Project a source selection onto the literal text runs it actually overlaps.
 * Delimiters and generated controls have no corresponding visible text. */
export function markdownQuoteRanges(root: Element, content: string, start: number, end: number): Range[] {
  const ranges: Range[] = [];
  for (const block of root.querySelectorAll("[data-source-start][data-source-end]")) {
    if (Number(block.getAttribute("data-source-end")) <= start || Number(block.getAttribute("data-source-start")) >= end) continue;
    for (const run of sourceRuns(block)) {
      const from = Math.max(start, run.start);
      const to = Math.min(end, run.end);
      if (from >= to) continue;
      const node = textAt(block, run.address);
      const raw = content.slice(run.start, run.end);
      if (!node || (node.data !== raw && (block.localName !== "pre" || node.data !== raw + "\n"))) continue;
      const range = root.ownerDocument.createRange();
      range.setStart(node, from - run.start);
      range.setEnd(node, to - run.start);
      ranges.push(range);
    }
  }
  return ranges;
}
