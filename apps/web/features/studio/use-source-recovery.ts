"use client";

import { useEffect, useEffectEvent, useState } from "react";
import type { ArtifactReferenceMessagePart, ArtifactResource } from "@alcuin/contracts";
import { alcuinApi } from "@/shared/lib/api";
import { composerDrafts, type SavedRewrite } from "./composer-draft-store";
import { isArtifactResource } from "./artifacts/artifact-workspace-model";
import { isValidPassageRange } from "./artifacts/rewrite-passage-model";

export function draftDocumentReference(artifact: ArtifactResource, status?: ArtifactReferenceMessagePart["source_run_status"]): ArtifactReferenceMessagePart {
  return {
    type: "artifact_reference", artifact_id: artifact.id, version: artifact.version, title: artifact.title,
    content_type: artifact.content_type, content: artifact.content, source_run_id: artifact.source_run_id, sha256: "",
    ...(status ? { source_run_status: status } : {}),
  };
}

export function useRewriteDraft(key: string, source: SavedRewrite | null, reference: ArtifactReferenceMessagePart | null,
  workspaceId: string, threadId: string | null, sourceStatus: (runId: string) => ArtifactReferenceMessagePart["source_run_status"]) {
  const [failure, setFailure] = useState<{ source: SavedRewrite; changed: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const statusOf = useEffectEvent(sourceStatus);
  useEffect(() => {
    if (!source || reference || !threadId) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && composerDrafts.read(key).rewriteSource === source;
    void alcuinApi.getArtifact(source.artifact_id, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])).then(artifact => {
      if (!current()) return;
      if (!isArtifactResource(artifact) || artifact.workspace_id !== workspaceId || artifact.thread_id !== threadId || artifact.id !== source.artifact_id) {
        setFailure({ source, changed: false });
      } else if (artifact.version !== source.version || artifact.content_type !== "text/markdown" || !isValidPassageRange(artifact.content, source.selection)) {
        setFailure({ source, changed: true });
      } else {
        composerDrafts.setDocument(key, { ...draftDocumentReference(artifact, statusOf(artifact.source_run_id)), selection: source.selection });
      }
    }).catch(() => { if (current()) setFailure({ source, changed: false }); });
    return () => controller.abort();
  }, [key, source, reference, workspaceId, threadId, attempt]);
  return { issue: failure?.source === source ? failure : null, retry() { setFailure(null); setAttempt(n => n + 1); } };
}
