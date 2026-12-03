"use client";

import type { ArtifactReferenceMessagePart } from "@alcuin/contracts";
import { FileQuestion, LoaderCircle } from "lucide-react";
import { useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { ArtifactReferenceDialog } from "./artifacts/artifact-reference";
import type { SourcePointer } from "./composer-draft-store";
import type { SourceIssue } from "./use-source-recovery";
import styles from "./composer-context-notice.module.css";

type ComposerContextNoticeProps = {
  issues: ReadonlyMap<SourcePointer, SourceIssue>;
  sources: SourcePointer[];
  onRetry: () => void;
  onOpenDocument: (artifactId: string) => void;
  onDismiss: () => void;
  onUseUpdated: (source: SourcePointer, reference: ArtifactReferenceMessagePart) => void;
};

const reasons = {
  checking: ["Checking availability…", "正在检查来源…"],
  unavailable: ["No longer available.", "来源已不可用。"],
  expired: ["This upload has expired. Attach the file again.", "上传已过期，请重新添加文件。"],
  used: ["This upload was already used. Attach the file again.", "文件已随其他消息发送，请重新添加。"],
  mismatch: ["The file differs from the saved draft. Add the intended file again.", "文件与草稿记录不符，请重新添加所需文件。"],
  retry: ["Couldn’t check this source. Try again.", "暂时无法检查此来源，请重试。"],
  manual: ["Add this source again to include it.", "请重新添加需要使用的来源。"],
  reselect: ["The document changed. Select the passage again.", "文档已变更，请重新选择段落。"],
  changed: ["A newer document version is available.", "文档已有新版。"],
  limit: ["The attachments exceed the limit for one message.", "这条消息的附件已超出上限。"],
  documentTooLarge: ["This document exceeds the 100 KB reference limit.", "文档超出单次引用的 100 KB 上限。"],
} satisfies Record<SourceIssue["reason"], [string, string]>;

export function ComposerContextNotice({ sources, issues, onDismiss, onRetry, onOpenDocument, onUseUpdated }: ComposerContextNoticeProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [selected, setSelected] = useState<SourcePointer | null>(null);
  const notice = useRef<HTMLElement>(null);
  const updated = selected && sources.includes(selected) && issues.get(selected)?.updated;
  if (!sources.length) return null;

  function focusComposer() {
    const input = notice.current?.closest(".composer")?.querySelector<HTMLTextAreaElement>("textarea");
    requestAnimationFrame(() => input?.isConnected && input.focus({ preventScroll: true }));
  }

  return (
    <aside ref={notice} className={styles.notice} aria-label={zh ? "草稿来源提醒" : "Draft source notice"}>
      <FileQuestion size={17} aria-hidden="true" />
      <div className={styles.body}>
        <p>{zh ? "草稿来源" : "Draft sources"}</p>
        <ul aria-live="polite">{sources.map((source, index) => {
          const issue = issues.get(source);
          const reason = issue?.reason ?? (source.kind === "unknown" || (source.kind === "file" && !source.attachment_id) ? "manual" : "checking");
          return <li key={index}><strong>{source.name}</strong> <span>
            {reason === "checking" && <LoaderCircle size={13} className={styles.spinner} aria-hidden="true" />}
            {reasons[reason][zh ? 1 : 0]}
          </span>{reason === "changed" && issue?.updated && <button type="button" onClick={() => setSelected(source)}>
            {zh ? "查看新版" : "Review update"}
          </button>}{reason === "reselect" && source.kind === "artifact" && <button type="button" onClick={() => onOpenDocument(source.artifact_id)}>
            {zh ? "打开原文" : "Open document"}
          </button>}</li>;
        })}</ul>
        <div className={styles.actions}>
          {sources.some((source) => issues.get(source)?.reason === "retry") && <button type="button" onClick={onRetry}>{zh ? "重试" : "Retry"}</button>}
          <button type="button" onClick={() => { focusComposer(); onDismiss(); }}>
            {sources.some(source => issues.get(source)?.reason === "reselect")
              ? (zh ? "移除待恢复的来源" : "Remove unresolved sources")
              : (zh ? "继续使用当前草稿" : "Continue with current draft")}
          </button>
        </div>
      </div>
      {selected?.kind === "artifact" && updated && <ArtifactReferenceDialog
        sent={false} reference={updated} onClose={() => setSelected(null)}
        review={{ originalVersion: selected.version, onAccept: () => {
          focusComposer();
          setSelected(null);
          onUseUpdated(selected, updated);
        } }}
      />}
    </aside>
  );
}
