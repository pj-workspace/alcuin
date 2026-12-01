"use client";

import { AlcuinApiError } from "@alcuin/sdk";
import type { ArtifactResource } from "@alcuin/contracts";
import { useLayoutEffect, useState, type RefObject } from "react";

import { alcuinApi } from "@/shared/lib/api";
import { markdownDomRange } from "@/shared/lib/markdown-dom-range";
import { canvasPositionInMotion, type CanvasRewriteTarget } from "../citations/canvas-citation-position";
import { artifactDocumentBody } from "./artifact-document-model";
import { emphasizeRewrite, rewriteBlocks, verifiedRewriteRange } from "./rewrite-landing";

type RewriteRequest = {
  id: string;
  thread: string;
  workspace: string;
  previous?: string;
  target: CanvasRewriteTarget;
};

export function useRewriteLanding({
  displayedArtifact, editorOpen, receiveVerifiedArtifact, workspaceId, threadId, surfaceRef, onNotify, onLookupChange, zh,
}: {
  displayedArtifact?: ArtifactResource;
  editorOpen: boolean;
  receiveVerifiedArtifact: (resource: ArtifactResource) => void;
  workspaceId: string | null;
  threadId: string | null;
  surfaceRef: RefObject<HTMLDivElement | null>;
  onNotify: (message: string) => void;
  onLookupChange: (pending: boolean) => void;
  zh: boolean;
}) {
  const [rewrite, setRewrite] = useState<RewriteRequest | null>(null);
  const [verified, setVerified] = useState<ArtifactResource | null>(null);
  const displayedVersion = displayedArtifact?.version;
  const displayedContent = displayedArtifact?.content;
  const displayedTitle = displayedArtifact?.title;
  const displayedType = displayedArtifact?.content_type;
  const atDestination = rewrite?.id === displayedArtifact?.id;
  const awaitingDocument = Boolean(rewrite && !verified && rewrite.previous === displayedArtifact?.id);
  const validDestination = atDestination || awaitingDocument;
  useLayoutEffect(() => {
    if (!rewrite || rewrite.thread !== threadId || rewrite.workspace !== workspaceId || editorOpen || !validDestination) return;
    const controller = new AbortController();
    const busyTimer = window.setTimeout(() => onLookupChange(true), 300);
    function clearPending() {
      window.clearTimeout(busyTimer);
      onLookupChange(false);
    }
    const stop = () => { controller.abort(); setRewrite(null); };
    document.addEventListener("wheel", stop, { passive: true });
    document.addEventListener("touchmove", stop, { passive: true });
    document.addEventListener("pointerdown", stop);
    document.addEventListener("keydown", stop);
    void alcuinApi.getArtifact(rewrite.id, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then(resource => {
      if (controller.signal.aborted) return;
      if (resource.id !== rewrite.id || resource.thread_id !== rewrite.thread || resource.workspace_id !== rewrite.workspace) throw new Error();
      receiveVerifiedArtifact(resource);
      setVerified(resource);
    }).catch(error => {
      if (controller.signal.aborted) return;
      const unavailable = error instanceof AlcuinApiError && (error.status === 403 || error.status === 404);
      onNotify(unavailable
        ? (zh ? "这份文档已不可用，仍可返回查看修改对照。" : "This document is unavailable. You can still return to the comparison.")
        : (zh ? "暂时无法读取最新原文，请返回修改对照后重试。" : "The latest document could not be loaded. Return to the comparison to try again."));
      setRewrite(null);
    }).finally(() => { if (!controller.signal.aborted) clearPending(); });
    return () => {
      controller.abort();
      clearPending();
      document.removeEventListener("wheel", stop);
      document.removeEventListener("touchmove", stop);
      document.removeEventListener("pointerdown", stop);
      document.removeEventListener("keydown", stop);
    };
  }, [rewrite, threadId, workspaceId, editorOpen, validDestination, receiveVerifiedArtifact, onNotify, onLookupChange, zh]);

  useLayoutEffect(() => {
    if (!rewrite) return;
    if (rewrite.thread !== threadId || rewrite.workspace !== workspaceId || editorOpen || !validDestination) {
      setRewrite(null);
      return;
    }
    if (!verified || !atDestination || displayedVersion === undefined || displayedTitle === undefined) return;
    const root = surfaceRef.current;
    const panel = root?.closest<HTMLElement>("#canvas-panel-artifact");
    if (!root || !panel) return;
    let animation = 0;
    let timer = 0;
    let clearHighlight: (() => void) | undefined;
    const locate = () => {
      if (document.activeElement !== panel || !panel.getClientRects().length || panel.getAttribute("aria-hidden") === "true") {
        setRewrite(null);
        return;
      }
      if (displayedVersion > rewrite.target.version) {
        onNotify(zh ? "文档已有后续修改，已打开最新内容。" : "This document has changed since the rewrite. Showing the latest content.");
        setRewrite(null);
        return;
      }
      if (canvasPositionInMotion(panel)) {
        animation = requestAnimationFrame(locate);
        return;
      }
      const exact = displayedType === "text/markdown" && verified.version === displayedVersion
        && verified.content === displayedContent && verifiedRewriteRange(verified.content, verified.version, rewrite.target);
      const blocks = exact ? rewriteBlocks(root, verified.content, displayedTitle, rewrite.target) : [];
      if (blocks.length) {
        const body = artifactDocumentBody(verified.content, displayedTitle);
        const offset = verified.content.length - body.length;
        const ranges = blocks.map(block => block.hasAttribute("data-document-heading") ? null :
          markdownDomRange(block, body, Math.max(Number(block.dataset.sourceStart), rewrite.target.start - offset),
            Math.min(Number(block.dataset.sourceEnd), rewrite.target.end - offset)));
        clearHighlight = emphasizeRewrite(panel, blocks, ranges.filter((range): range is Range => Boolean(range)), ranges[0]);
        timer = window.setTimeout(() => setRewrite(null), 2200);
      } else {
        onNotify(zh ? "已打开文档，暂时无法定位改写内容。" : "Opened the document. The rewritten passage could not be located.");
        setRewrite(null);
      }
    };
    animation = requestAnimationFrame(locate);
    return () => { cancelAnimationFrame(animation); window.clearTimeout(timer); clearHighlight?.(); };
  }, [rewrite, verified, displayedVersion, displayedContent, displayedTitle, displayedType, threadId, workspaceId, atDestination, validDestination, editorOpen, surfaceRef, onNotify, zh]);

  return (request: RewriteRequest | null) => {
    setVerified(null);
    setRewrite(request);
  };
}
