"use client";

import type { ArtifactReferenceMessagePart, ArtifactResource, AttachmentResource } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { useEffect, useEffectEvent, useReducer, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { isArtifactResource } from "./artifacts/artifact-workspace-model";
import { isValidPassageRange } from "./artifacts/rewrite-passage-model";
import { composerDrafts, type SourcePointer } from "./composer-draft-store";

export type SourceIssue = {
  reason: "checking" | "unavailable" | "expired" | "used" | "mismatch" | "retry" | "manual" | "changed" | "reselect" | "limit" | "documentTooLarge";
  updated?: ArtifactReferenceMessagePart;
};

type RunStatus = ArtifactReferenceMessagePart["source_run_status"];

export function draftReference(artifact: ArtifactResource, status?: RunStatus): ArtifactReferenceMessagePart {
  return {
    type: "artifact_reference", artifact_id: artifact.id, version: artifact.version,
    title: artifact.title, content_type: artifact.content_type, content: artifact.content,
    source_run_id: artifact.source_run_id, sha256: "",
    ...(status ? { source_run_status: status } : {}),
  };
}

function lookupError(error: unknown): SourceIssue {
  if (error instanceof AlcuinApiError) {
    switch (error.status) {
      case 403: case 404: return { reason: "unavailable" };
      case 409: return { reason: "used" };
      case 410: return { reason: "expired" };
      case 412: return { reason: "mismatch" };
    }
  }
  return { reason: "retry" };
}

export function useSourceRecovery({ draftKey, workspaceId, threadId, enabled, restoreReady, runStatus }: {
  draftKey: string;
  workspaceId: string;
  threadId: string | null;
  enabled: boolean;
  restoreReady: (resource: AttachmentResource, source: { sha256?: string }, index: number) => boolean;
  runStatus: (runId: string) => RunStatus;
}) {
  const [issues, setIssues] = useState<ReadonlyMap<SourcePointer, SourceIssue>>(() => new Map());
  const [attempt, retry] = useReducer((n: number) => n + 1, 0);
  const statusOf = useEffectEvent(runStatus);

  useEffect(() => {
    if (!enabled) {
      setIssues((current) => current.size ? new Map() : current);
      return;
    }
    const scope = new AbortController();
    const outstanding = () => composerDrafts.read(draftKey).missingPointers;
    const candidates = outstanding().filter((source) =>
      source.kind === "artifact" || (source.kind === "file" && source.attachment_id));
    if (!candidates.length) {
      setIssues((current) => current.size ? new Map() : current);
      return;
    }
    const timeout = new AbortController();
    const timer = window.setTimeout(() => timeout.abort(), 10_000);
    const signal = AbortSignal.any([scope.signal, timeout.signal]);

    function report(source: SourcePointer, issue: SourceIssue) {
      if (!scope.signal.aborted && outstanding().includes(source)) {
        setIssues((previous) => new Map(previous).set(source, issue));
      }
    }
    async function restore(source: SourcePointer) {
      if (source.kind === "unknown") return;
      try {
        if (source.kind === "file" && source.attachment_id) {
          const file = await alcuinApi.getStagedAttachment(source.attachment_id, signal, source.sha256);
          if (signal.aborted || !outstanding().includes(source)) return;
          if (file.workspace_id !== workspaceId || file.id !== source.attachment_id) {
            report(source, { reason: "unavailable" });
          } else if (!restoreReady(file, source, composerDrafts.attachmentInsertionIndex(draftKey, source))) {
            report(source, { reason: "limit" });
          }
        } else if (source.kind === "artifact") {
          const artifact = await alcuinApi.getArtifact(source.artifact_id, signal);
          if (signal.aborted || !outstanding().includes(source)) return;
          if (!isArtifactResource(artifact) || artifact.workspace_id !== workspaceId || artifact.thread_id !== threadId ||
              artifact.id !== source.artifact_id || artifact.version < source.version) {
            report(source, { reason: "unavailable" });
            return;
          }
          if (source.selection !== undefined && (source.version !== artifact.version || !source.selection ||
              artifact.content_type !== "text/markdown" || !isValidPassageRange(artifact.content, source.selection))) {
            report(source, { reason: "reselect" });
            return;
          }
          if (new TextEncoder().encode(artifact.content).byteLength > 100_000) {
            report(source, { reason: "documentTooLarge" });
            return;
          }
          // A document the user picked while the lookup was in flight takes precedence.
          if (composerDrafts.read(draftKey).reference) {
            report(source, { reason: "manual" });
            return;
          }
          const reference = draftReference(artifact, statusOf(artifact.source_run_id));
          if (source.version === artifact.version) {
            composerDrafts.setReference(draftKey, source.selection ? { ...reference, selection: source.selection } : reference);
          } else report(source, { reason: "changed", updated: reference });
        }
      } catch (error) {
        report(source, lookupError(error));
      }
    }
    setIssues(new Map(candidates.map((source) => [source, { reason: "checking" }])));
    void Promise.all(candidates.map(restore)).finally(() => clearTimeout(timer));
    return () => { scope.abort(); clearTimeout(timer); };
  }, [draftKey, workspaceId, threadId, enabled, restoreReady, attempt]);

  return { issues, retry };
}
