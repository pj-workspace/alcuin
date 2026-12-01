import { markdownVisibleOverlap } from "../../../shared/lib/markdown-dom-range.ts";
import type { CanvasRewriteTarget } from "../citations/canvas-citation-position";
import { artifactDocumentHeading } from "./artifact-document-model.ts";

export function verifiedRewriteRange(content: string, version: number, target: CanvasRewriteTarget) {
  const { start, end, text } = target;
  return version === target.version && Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start >= 0 && end <= content.length && start < end && Boolean(text.trim())
    && content.slice(start, end) === text;
}

export function rewriteBlocks(root: HTMLElement, content: string, title: string, target: CanvasRewriteTarget) {
  const documentHeading = artifactDocumentHeading(content, title);
  const offset = documentHeading?.bodyStart ?? 0;
  const elements = [...root.querySelectorAll<HTMLElement>("[data-source-start][data-source-end]")];
  const matches = elements.filter(element => {
    const heading = element.hasAttribute("data-document-heading");
    const start = Number(element.dataset.sourceStart) + (heading ? 0 : offset);
    const end = Number(element.dataset.sourceEnd) + (heading ? 0 : offset);
    if (start >= target.end || end <= target.start || !element.getClientRects().length) return false;
    if (heading) {
      return documentHeading && documentHeading.start < target.end && documentHeading.end > target.start;
    }
    return markdownVisibleOverlap(element, target.start - offset, target.end - offset);
  });
  const ancestors = new Set<HTMLElement>();
  for (const element of matches) {
    for (let parent = element.parentElement; parent && parent !== root; parent = parent.parentElement) ancestors.add(parent);
  }
  return matches.filter(element => !ancestors.has(element));
}

export function emphasizeRewrite(panel: HTMLElement, blocks: HTMLElement[], ranges: Range[], firstRange: Range | null | undefined) {
  const first = blocks[0]!;
  const wasFocusable = first.hasAttribute("tabindex");
  if (!wasFocusable) first.tabIndex = -1;
  for (const block of blocks) block.dataset.rewriteHighlight = "true";
  const bounds = panel.getBoundingClientRect();
  const highlight = typeof CSS !== "undefined" && CSS.highlights && typeof Highlight !== "undefined" && ranges.length
    ? new Highlight(...ranges) : undefined;
  if (highlight) {
    CSS.highlights.set("artifact-rewritten-passage", highlight);
    for (const range of ranges) {
      const block = range.startContainer.parentElement?.closest<HTMLElement>('[data-rewrite-highlight="true"]');
      if (block) block.dataset.rewriteExact = "true";
    }
  }
  const toolbar = panel.querySelector(".artifact-workspace-toolbar");
  const visibleTop = Math.max(bounds.top, toolbar?.getBoundingClientRect().bottom ?? bounds.top, 0);
  const visibleBottom = Math.min(bounds.bottom, window.innerHeight);
  const available = visibleBottom - visibleTop;
  const inset = Math.min(24, Math.max(0, available * 0.08));
  const blockRect = first.getBoundingClientRect();
  let passage = blockRect;
  if (firstRange && blockRect.height > available / 2) {
    const rangeRect = firstRange.getBoundingClientRect();
    passage = rangeRect.height <= available - 2 * inset ? rangeRect
      : [...firstRange.getClientRects()].find(rect => rect.width > 0 && rect.height > 0) ?? blockRect;
  }
  if (passage.top < visibleTop + inset || passage.bottom > visibleBottom - inset) {
    panel.scrollTop += passage.top - visibleTop - inset;
  }
  first.focus({ preventScroll: true });
  return () => {
    if (highlight && CSS.highlights.get("artifact-rewritten-passage") === highlight) CSS.highlights.delete("artifact-rewritten-passage");
    for (const block of blocks) {
      delete block.dataset.rewriteExact;
      delete block.dataset.rewriteHighlight;
    }
    if (!wasFocusable) {
      // Removing tabindex from a focused paragraph can move keyboard focus to the page.
      const restoreTabIndex = () => first.removeAttribute("tabindex");
      if (first.ownerDocument.activeElement === first) first.addEventListener("blur", restoreTabIndex, { once: true });
      else restoreTabIndex();
    }
  };
}
