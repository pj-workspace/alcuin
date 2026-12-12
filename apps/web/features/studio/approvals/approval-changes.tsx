"use client";

import { ArrowRight, LoaderCircle, Send } from "lucide-react";
import { useId, useEffect, useRef } from "react";

import { useI18n } from "@/shared/lib/i18n";
import { reasonLimit } from "./approval-draft";
import type { ActionField, ApprovalRecord } from "./approval-model";
import styles from "./approval-changes.module.css";

export function CorrectionEditor({ value, disabled, sending, hasNote, error, onChange, onBack, onSend }: {
  value: string;
  disabled: boolean;
  sending: boolean;
  hasNote: boolean;
  error: string | null;
  onChange(value: string): void;
  onBack(): void;
  onSend(): void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === "zh";
  const id = useId();
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = editor.current;
    box?.focus({ preventScroll: true });
    box?.parentElement?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, []);
  return <div className={styles.editor}>
    <label htmlFor={id}>{t("What should change?")}</label>
    <textarea data-response-field="correction" id={id} ref={editor} value={value} dir="auto" rows={2} maxLength={reasonLimit}
      disabled={disabled} onChange={event => onChange(event.currentTarget.value)}
      placeholder={zh ? "指出需要更改的对象、范围或做法" : "Describe the correct target, scope or approach"}
      aria-describedby={id + "-hint"} onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }} />
    <small id={id + "-hint"}>{zh
      ? "AI 会收到你的要求，原操作不会执行。新的操作仍需确认。请勿填写密码。"
      : "The AI will receive your instruction. This action will be declined. New changes need approval. Do not include passwords."}
      {hasNote && (zh ? "已填的原因只随决定留档。" : "Your reason stays in the decision record.")}
    </small>
    {error && <p className="action-confirmation-error" role="alert">{error}</p>}
    <div className="action-confirmation-actions">
      {value.length >= reasonLimit - 50 && <span className={styles.count}>{value.length}/{reasonLimit}</span>}
      <button type="button" className="button secondary" disabled={disabled} onClick={onBack}>{zh ? "返回" : "Back"}</button>
      <button type="button" className="button dark" disabled={disabled || !value.trim()} onClick={onSend}>
        {sending ? <LoaderCircle size={14} aria-hidden className="action-saving" /> : <Send size={14} aria-hidden />}
        {t("Decline and send")}
      </button>
    </div>
  </div>;
}

export function ChangeSummary({ revision, fields }: {
  revision: NonNullable<ApprovalRecord["revision"]>;
  fields: ActionField[];
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const changes = fields.filter(field => field.change).length;
  return <div className={styles.summary}>
    {revision.partial
      ? (zh ? "只能对比可见内容，请核对完整操作范围。" : "Only visible fields can be compared. Check the full scope.")
      : changes > 0
        ? (zh ? `与上次提议相比，${changes} 项有变化` : `${changes} ${changes === 1 ? "field differs" : "fields differ"} from the previous proposal`)
        : (zh ? "操作内容与上次提议相同，请仔细核对。" : "These details match the previous proposal. Check them carefully.")}
  </div>;
}

export function ActionValue({ field }: { field: ActionField }) {
  const zh = useI18n().locale === "zh";
  if (!field.change) return <bdi>{field.value}</bdi>;
  return <span className={styles.difference}>
    {field.before !== undefined && <span className={styles.previous}>
      <span className={styles.hidden}>{zh ? "上次提议" : "Previous proposal"} </span><bdi>{field.before}</bdi>
    </span>}
    {field.change === "changed" && <ArrowRight aria-hidden size={14} />}
    {field.change === "removed" ? <span>{zh ? "本次已移除" : "Removed"}</span> : <strong>
      {field.change === "added" ? (zh ? "新增 " : "Added ") : <span className={styles.hidden}>{zh ? "本次提议" : "New proposal"} </span>}
      <bdi>{field.value}</bdi>
    </strong>}
  </span>;
}
