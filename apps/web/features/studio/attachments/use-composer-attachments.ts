"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

import type { AttachmentResource } from "@alcuin/contracts";
import { alcuinApi } from "@/shared/lib/api";
import {
  createAttachmentDraftStore,
  normalizedMediaType,
  attachmentDigest,
  attachmentSources,
  readyAttachmentResources,
  validateReadyAttachment,
  validateAttachmentFiles,
} from "./attachment-upload-model";
import type { AttachmentValidationIssue, ComposerAttachment } from "./types";

// Browser-memory only. Upload completion follows the item even if its new-thread
// draft was promoted or the originating Studio component unmounted.
const drafts = createAttachmentDraftStore();

async function upload(scope: string, item: ComposerAttachment, syncSources: (scope: string) => void) {
  if (!item.file) return;
  drafts.update(scope, { type: "started", localId: item.localId, phase: item.kind === "document" ? "processing" : "uploading" });
  try {
    const [resource, sha256] = await Promise.all([
      alcuinApi.uploadAttachment(item.file, item.uploadId),
      attachmentDigest(item.file),
    ]);
    const owner = drafts.ownerOf(item.localId);
    if (owner === undefined) {
      // The user explicitly removed this item before its upload completed.
      await alcuinApi.deleteAttachment(resource.id).catch(() => undefined);
      return;
    }
    drafts.update(owner, { type: "ready", localId: item.localId, resource, sha256 });
    syncSources(owner);
  } catch (reason) {
    const owner = drafts.ownerOf(item.localId);
    if (owner !== undefined) drafts.update(owner, {
      type: "failed", localId: item.localId,
      message: reason instanceof Error ? reason.message : "Attachment upload failed",
    });
  }
}

export function useComposerAttachments(scopeKey: string, onSourcesChange: (scope: string, sources: ReturnType<typeof attachmentSources>) => void) {
  const syncSources = useCallback((scope: string) => {
    onSourcesChange(scope, attachmentSources(drafts.get(scope)));
  }, [onSourcesChange]);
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
      syncSources(scopeKey);
      for (const item of next) void upload(scopeKey, item, syncSources);
    }
    return issues;
  }, [scopeKey, syncSources]);

  const insertReady = useCallback((resource: AttachmentResource, blob?: Blob, sha256?: string, index?: number): AttachmentValidationIssue | null => {
    const current = drafts.get(scopeKey);
    const issue = validateReadyAttachment(resource, current);
    if (issue) return issue;
    if (current.some((item) => item.resource?.id === resource.id)) return null;
    const item: ComposerAttachment = {
      localId: resource.id, uploadId: resource.id, file: null, kind: resource.kind,
      name: resource.name, mediaType: resource.media_type, sizeBytes: resource.size_bytes,
      status: "ready", resource, sha256, objectUrl: blob ? URL.createObjectURL(blob) : null, error: null,
    };
    drafts.update(scopeKey, { type: "queued", attachments: [item], index });
    syncSources(scopeKey);
    return null;
  }, [scopeKey, syncSources]);

  const adoptReady = useCallback((resource: AttachmentResource, blob: Blob): AttachmentValidationIssue | null =>
    resource.kind === "image" ? insertReady(resource, blob) : "unsupported_type", [insertReady]);
  const restoreReady = useCallback((resource: AttachmentResource, source?: { sha256?: string }, index?: number) => {
    if (source?.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(source.sha256)) return false;
    return insertReady(resource, undefined, source?.sha256?.toLowerCase(), index) === null;
  }, [insertReady]);

  const promoteScope = useCallback((from: string, to: string) => {
    if (from === to || !drafts.get(from).length) return;
    drafts.promote(from, to);
    syncSources(from);
    syncSources(to);
  }, [syncSources]);

  const retry = useCallback((localId: string) => {
    const item = drafts.get(scopeKey).find((candidate) => candidate.localId === localId);
    if (!item || item.status !== "error") return;
    void upload(scopeKey, item, syncSources);
  }, [scopeKey, syncSources]);

  const remove = useCallback((localId: string) => {
    const item = drafts.get(scopeKey).find((candidate) => candidate.localId === localId);
    if (!item) return;
    revokeObjectUrl(item.objectUrl);
    drafts.update(scopeKey, { type: "removed", localId });
    syncSources(scopeKey);
    if (item.resource) void alcuinApi.deleteAttachment(item.resource.id).catch(() => undefined);
  }, [scopeKey, syncSources]);

  const readyResources = useMemo(
    () => readyAttachmentResources(items),
    [items],
  );

  const clearAccepted = useCallback((ids: readonly string[], acceptedScope = scopeKey) => {
    const before = drafts.get(acceptedScope);
    drafts.clearAccepted(acceptedScope, ids);
    if (before !== drafts.get(acceptedScope)) syncSources(acceptedScope);
  }, [scopeKey, syncSources]);

  return {
    items,
    addFiles,
    adoptReady,
    restoreReady,
    promoteScope,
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
