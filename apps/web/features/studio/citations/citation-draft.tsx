"use client";

import { useEffect } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { composerDrafts, sameCitation, type DraftCitation } from "../composer-draft-store";
import { ComposerCitationReferences } from "./citation-followup";

function LoadCitation({ draftKey, threadId, item }: { draftKey: string; threadId: string; item: DraftCitation }) {
  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const snapshot = await alcuinApi.previewCitation(threadId, item.pointer, controller.signal);
        if (!controller.signal.aborted) composerDrafts.resolveCitation(draftKey, item, snapshot);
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
    <ComposerCitationReferences items={items} disabled={disabled}
      onRetry={pointer => composerDrafts.retryCitation(draftKey, pointer)} onRemove={pointer => {
        composerDrafts.removeCitations(draftKey, items.filter(item => sameCitation(item.pointer, pointer)));
      }} />
  </>;
}
