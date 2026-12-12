"use client";

import { useEffect } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { composerDrafts, sameCitation, type DraftCitation } from "../composer-draft-store";
import { ComposerCitationReferences } from "./citation-followup";
import { isHumanAnswerCitation, savedAnswer } from "./citation-model";

function LoadCitation({ draftKey, threadId, item }: { draftKey: string; threadId: string; item: DraftCitation }) {
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const request = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
        const snapshot = await alcuinApi.previewCitation(threadId, item.pointer, request);
        request.throwIfAborted();
        const valid = !isHumanAnswerCitation(snapshot.metadata, snapshot.locator) || savedAnswer(snapshot, threadId);
        if (!controller.signal.aborted) composerDrafts.resolveCitation(draftKey, item, valid ? snapshot : null);
      } catch {
        if (!controller.signal.aborted) composerDrafts.resolveCitation(draftKey, item, null);
      }
    });
    return () => controller.abort();
  }, [draftKey, threadId, item]);
  return null;
}

export function CitationDraft({ items, draftKey, threadId, disabled }: {
  items: DraftCitation[]; draftKey: string; threadId: string | null; disabled: boolean;
}) {
  return <>
    {threadId && items.filter(item => !item.snapshot && !item.failed).map(item => <LoadCitation
      key={JSON.stringify([item.pointer.run_id, item.pointer.event_id])} item={item} draftKey={draftKey} threadId={threadId} />)}
    <ComposerCitationReferences draftKey={draftKey} items={items} threadId={threadId} disabled={disabled}
      onRetry={pointer => composerDrafts.retryCitation(draftKey, pointer)} onRemove={pointer => {
        composerDrafts.removeCitations(draftKey, items.filter(item => sameCitation(item.pointer, pointer)));
      }} />
  </>;
}
