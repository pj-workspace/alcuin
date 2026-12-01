"use client";

import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, samePassage, type ComposerDraft, type SavedPassage } from "../composer-draft-store";
import { PassageReferenceButton } from "./passage-followup";
import styles from "./passage-followup.module.css";

export function ComposerPassage({ draftKey, threadId, pointer, passage, disabled, onRemove }: {
  draftKey: string;
  threadId: string | null;
  pointer: SavedPassage;
  passage: ComposerDraft["passage"];
  disabled: boolean;
  onRemove(): void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (passage || !threadId) return;
    const controller = new AbortController();
    const { attachment_id, start, end } = pointer;
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const result = await alcuinApi.previewAttachmentPassage(threadId, { attachment_id, start, end }, controller.signal);
        if (controller.signal.aborted || composerDrafts.read(draftKey).passagePointer !== pointer) return;
        if (!samePassage(result, pointer)) throw new Error("Passage changed");
        composerDrafts.stagePassage(draftKey, result);
      } catch { if (!controller.signal.aborted) setFailed(true); }
    });
    return () => controller.abort();
  }, [attempt, draftKey, passage, pointer, threadId]);
  return <div className={styles.draft} data-testid="composer-passage-reference">
    <div className={styles.draftRow}>
      {passage ? <PassageReferenceButton reference={passage} /> : <span>{pointer.name}</span>}
      <button type="button" className="icon-button quiet" disabled={disabled} onClick={onRemove}
        aria-label={zh ? "移除段落引用" : "Remove passage reference"}><X size={15} /></button>
    </div>
    {!passage && <p role="status">{failed ? <>
      {zh ? "暂时无法恢复引用原文。" : "Couldn’t restore the referenced passage."}{" "}
      <button type="button" className="button secondary" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>
        <RotateCcw size={13} />{zh ? "重试" : "Retry"}</button>
    </> : (zh ? "正在恢复引用原文…" : "Restoring the referenced passage…")}</p>}
  </div>;
}
