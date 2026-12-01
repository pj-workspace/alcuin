import type { ArtifactResource } from "@alcuin/contracts";

export type CanvasCitationPosition = {
  artifactId: string;
  eventId: string;
  entry: "inline" | "list";
  occurrence: number;
  offset: number;
  top: number;
};

export type CanvasRewriteTarget = { version: number; start: number; end: number; text: string };

export type CanvasCitationHandle = {
  openTaskDocument(resource: ArtifactResource): "ready" | "editing" | "missing";
  selectDocument(artifactId: string, target?: CanvasRewriteTarget): "ready" | "editing" | "missing";
  selectForReturn(position: CanvasCitationPosition, anchor: HTMLElement): "ready" | "editing" | "missing";
};

function markers(root: HTMLElement, entry: CanvasCitationPosition["entry"], eventId: string) {
  const element = entry === "inline" ? ".citation-inline" : "li";
  return [...root.querySelectorAll<HTMLElement>(element + '[data-citation-event="' + CSS.escape(eventId) + '"]')];
}

export function captureCanvasPosition(anchor: HTMLElement): CanvasCitationPosition | null {
  const document = anchor.closest<HTMLElement>("[data-artifact-id]");
  const panel = document?.closest<HTMLElement>("#canvas-panel-artifact");
  const marker = anchor.closest<HTMLElement>("[data-citation-event]");
  const eventId = marker?.dataset.citationEvent;
  if (!document?.dataset.artifactId || !panel || !marker || !eventId) return null;
  const entry = marker.matches(".citation-inline") ? "inline" : "list";
  return {
    artifactId: document.dataset.artifactId, eventId, entry,
    occurrence: markers(document, entry, eventId).indexOf(marker),
    offset: anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top,
    top: panel.scrollTop,
  };
}

// The document entrance, tab transition, and expanding source rows can all move the anchor.
export function canvasPositionInMotion(panel: HTMLElement) {
  const animations = panel.getAnimations({ subtree: true });
  for (let ancestor = panel.parentElement; ancestor; ancestor = ancestor.parentElement) {
    animations.push(...ancestor.getAnimations());
  }
  return animations.some(animation => animation.playState === "running" &&
    Number.isFinite(animation.effect?.getComputedTiming().endTime));
}

export function restoreCanvasPosition(panel: HTMLElement, position: CanvasCitationPosition, original: HTMLElement) {
  const document = panel.querySelector<HTMLElement>("[data-artifact-id]");
  if (document?.dataset.artifactId !== position.artifactId) return false;
  const marker = markers(document, position.entry, position.eventId)[position.occurrence];
  const anchor = marker && (marker.contains(original) ? original : position.entry === "inline" ? marker :
    marker.querySelector<HTMLElement>(".citation-origin-launch"));
  if (anchor && !anchor.closest("[inert]") && anchor.getClientRects().length) {
    panel.scrollTop += anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top - position.offset;
    anchor.focus({ preventScroll: true });
    return true;
  }
  panel.scrollTop = position.top;
  panel.focus({ preventScroll: true });
  return false;
}
