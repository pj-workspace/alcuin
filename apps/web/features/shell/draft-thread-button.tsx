"use client";

import { Pencil } from "lucide-react";
import { useCallback, useId, useSyncExternalStore, type ComponentProps } from "react";
import { composerDrafts } from "@/features/studio/composer-draft-store";
import { useI18n } from "@/shared/lib/i18n";
import "./draft-thread-button.css";

type Props = ComponentProps<"button"> & { draftScope?: string };

export function useHasComposerDraft(draftScope?: string) {
  const read = useCallback(() => {
    if (!draftScope) return false;
    const draft = composerDrafts.read(draftScope);
    return Boolean(draft.text.trim() || draft.webSource || draft.voice || draft.voiceReviews.length || draft.reference ||
      draft.passagePointer || draft.citations.length || draft.messages.length || draft.attachmentNames.length || draft.missingSources.length);
  }, [draftScope]);
  return useSyncExternalStore(composerDrafts.subscribe, read, () => false);
}

export function DraftThreadButton({ draftScope, children, ...props }: Props) {
  const { locale } = useI18n();
  const descriptionId = useId();
  const hasDraft = useHasComposerDraft(draftScope);
  return (
    <button {...props} aria-describedby={hasDraft ? descriptionId : undefined}>
      {children}
      <span id={descriptionId} aria-hidden="true" className="sidebar-draft-marker" data-visible={hasDraft}>
        <Pencil size={10} aria-hidden="true" />{locale === "zh" ? "草稿" : "Draft"}
      </span>
    </button>
  );
}
