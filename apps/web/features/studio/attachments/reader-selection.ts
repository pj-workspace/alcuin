// DOM Range uses UTF-16 offsets for text and child indices for elements.
// The attachment API uses Unicode code points in the complete extracted source.
export function passageSelection(range: Range, root: HTMLElement): { start: number; end: number } | null {
  if (range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;

  let selected = false;
  let invalid = false;
  let start: number | undefined;
  let end: number | undefined;
  let hasContent = false;

  function boundary(node: Node, offset: number) {
    if (node === range.startContainer && offset === range.startOffset) selected = true;
    if (node === range.endContainer && offset === range.endOffset) selected = false;
  }

  function visit(node: Node, source: { position: number } | null) {
    if (invalid) return;
    if (node.nodeType === 3) {
      if (!source && (node === range.startContainer || node === range.endContainer)) { invalid = true; return; }
      const text = (node as Text).data;
      const from = node === range.startContainer ? range.startOffset : 0;
      const to = node === range.endContainer ? range.endOffset : text.length;
      boundary(node, from);
      if (selected && from < to) {
        // Reject a programmatic boundary inside a surrogate pair rather than widening the quote.
        const splitsPair = (i: number) => /[\uD800-\uDBFF]/.test(text.charAt(i - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(i));
        if (!source || splitsPair(from) || splitsPair(to)) { invalid = true; return; }
        const value = text.slice(from, to);
        const localStart = source.position + [...text.slice(0, from)].length;
        if (end !== undefined && localStart < end) { invalid = true; return; }
        start ??= localStart;
        end = localStart + [...value].length;
        hasContent ||= Boolean(value.trim());
      }
      if (source) source.position += [...text].length;
      if (node === range.endContainer) selected = false;
      return;
    }

    if (node.nodeType !== 1) return;
    const element = node as HTMLElement;
    if (element.hasAttribute("data-source-text")) {
      const raw = element.getAttribute("data-source-start");
      const position = Number(raw);
      if (source || !raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(position)) { invalid = true; return; }
      source = { position };
    }
    if (!source && (node === range.startContainer || node === range.endContainer) &&
        !element.querySelector("[data-source-text]")) { invalid = true; return; }
    for (let index = 0; index <= node.childNodes.length; index++) {
      boundary(node, index);
      const child = node.childNodes[index];
      if (child) visit(child, source);
    }
  }

  visit(root, null);
  return !invalid && hasContent && start !== undefined && end !== undefined && Number.isSafeInteger(end)
    ? { start, end } : null;
}
