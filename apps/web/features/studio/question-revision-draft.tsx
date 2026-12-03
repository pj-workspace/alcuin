"use client";

import { CornerUpLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import type { QuestionRevision } from "./composer-draft-store";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./question-revision-draft.module.css";

export function QuestionRevisionDraft({ source, hadFiles, keepsMaterial, disabled, onCancel, children }: {
  source: QuestionRevision;
  hadFiles: boolean;
  keepsMaterial: boolean;
  disabled: boolean;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const label = zh ? "正在改问" : "Revising a question";
  const cancel = zh ? "取消改问" : "Cancel revision";
  return <div className={styles.draft} role="group" aria-label={label}>
    <CornerUpLeft size={17} aria-hidden/>
    <div className={styles.text}>
      <strong>{label}</strong>
      <p title={source.originalText}>{source.originalText}</p>
      <small>{zh ? "原问答会保留。" : "The original exchange stays in this chat."}
        {hadFiles && (zh ? " 如需使用原文件，请重新添加附件。" : " Attach the original files again if needed.")}</small>
      {children}
      {keepsMaterial && <small>{zh ? "取消改问后，新添加的资料会留在草稿中。" : "New files and other materials stay in your draft if you cancel."}</small>}
    </div>
    <button type="button" title={cancel} aria-label={cancel} disabled={disabled} onClick={onCancel}><X size={16} aria-hidden/></button>
  </div>;
}
