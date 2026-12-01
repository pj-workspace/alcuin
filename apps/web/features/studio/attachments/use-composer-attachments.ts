"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import { alcuinApi } from "@/shared/lib/api";
import {
  createAttachmentDraftStore,
  normalizedMediaType,
  validateAttachmentFiles,
  validateGeneratedImage,
} from "./attachment-upload-model";
import type { AttachmentValidationIssue, ComposerAttachment } from "./types";

// Browser-memory only. Upload completion follows the item even if its new-thread
// draft was promoted or the originating Studio component unmounted.
const drafts = createAttachmentDraftStore();

async function upload(scope: string, item: ComposerAttachment) {
  if (!item.file) return;
  drafts.update(scope, { type: "started", localId: item.localId, phase: item.kind === "document" ? "processing" : "uploading" });
  try {
    const resource = await alcuinApi.uploadAttachment(item.file, item.uploadId);
    const owner = drafts.ownerOf(item.localId);
    if (owner === undefined) {
      // The user explicitly removed this item before its upload completed.
      await alcuinApi.deleteAttachment(resource.id).catch(() => undefined);
      return;
    }
    drafts.update(owner, { type: "ready", localId: item.localId, resource });
  } catch (reason) {
    const owner = drafts.ownerOf(item.localId);
    if (owner !== undefined) drafts.update(owner, {
      type: "failed", localId: item.localId,
      message: reason instanceof Error ? reason.message : "Attachment upload failed",
    });
  }
}

export function useComposerAttachments(scopeKey: string) {
  const snapshot = useCallback(() => drafts.get(scopeKey), [scopeKey]);
  const items = useSyncExternalStore(drafts.subscribe, snapshot, snapshot);

  const addFiles = useCallback((fileList: File[] | FileList): AttachmentValidationIssue[] => {
    const { accepted, issues } = validateAttachmentFiles(Array.from(fileList), drafts.get(scopeKey));
    const next = accepted.map(({ file, kind }): ComposerAttachment => ({
      localId: `local-${crypto.randomUUID()}`,
      uploadId: crypto.randomUUID(),
      file,
      kind,
      name: file.name,
      mediaType: normalizedMediaType(file, kind),
      sizeBytes: file.size,
      status: "queued",
      objectUrl: kind === "image" ? URL.createObjectURL(file) : null,
      resource: null,
      error: null,
    }));
    if (next.length > 0) {
      drafts.update(scopeKey, { type: "queued", attachments: next });
      for (const item of next) void upload(scopeKey, item);
    }
    return issues;
  }, [scopeKey]);

  const adoptReady = useCallback((resource: AttachmentResource, blob: Blob): AttachmentValidationIssue | null => {
    const current = drafts.get(scopeKey);
    const issue = validateGeneratedImage(resource, current);
    if (issue || current.some(item => item.resource?.id === resource.id)) return issue;
    drafts.update(scopeKey, { type: "queued", attachments: [{
      localId: resource.id, uploadId: resource.id, file: null, kind: "image",
      name: resource.name, mediaType: resource.media_type, sizeBytes: resource.size_bytes,
      status: "ready", resource, objectUrl: URL.createObjectURL(blob), error: null,
    }] });
    return null;
  }, [scopeKey]);

  const retry = useCallback((localId: string) => {
    const item = drafts.get(scopeKey).find((candidate) => candidate.localId === localId);
    if (!item || item.status !== "error") return;
    void upload(scopeKey, item);
  }, [scopeKey]);

  const remove = useCallback((localId: string) => {
    const item = drafts.get(scopeKey).find((candidate) => candidate.localId === localId);
    if (!item) return;
    revokeObjectUrl(item.objectUrl);
    drafts.update(scopeKey, { type: "removed", localId });
    if (item.resource) void alcuinApi.deleteAttachment(item.resource.id).catch(() => undefined);
  }, [scopeKey]);

  const readyResources = useMemo(
    () => items.flatMap(item => item.status === "ready" && item.resource ? [item.resource] : []),
    [items],
  );

  const clearAccepted = useCallback((ids: readonly string[], acceptedScope = scopeKey) => {
    drafts.clearAccepted(acceptedScope, ids);
  }, [scopeKey]);

  return {
    items,
    addFiles,
    adoptReady,
    promoteScope: drafts.promote,
    retry,
    remove,
    clearAccepted,
    readyResources,
    busy: items.some((item) => item.status === "queued" || item.status === "uploading" || item.status === "processing"),
    hasErrors: items.some((item) => item.status === "error"),
  };
}

function revokeObjectUrl(url: string | null) {
  if (url) URL.revokeObjectURL(url);
}

export type ComposerAttachmentController = ReturnType<typeof useComposerAttachments>;
