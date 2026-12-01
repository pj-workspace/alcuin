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
