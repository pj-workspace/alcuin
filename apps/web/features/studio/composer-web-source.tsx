"use client";

import { Globe, Pencil, X } from "lucide-react";
import { useId, useLayoutEffect, useRef } from "react";
import type { WebSourceDraft } from "./composer-draft-store";
import styles from "./composer-web-source.module.css";

type Props = {
  source: WebSourceDraft;
  available: boolean;
  disabled: boolean;
  zh: boolean;
  onChange: (source: WebSourceDraft | null) => void;
  onDone: () => void;
};

export function ComposerWebSource({ source, available, disabled, zh, onChange, onDone }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const note = useId();
  const editing = source.editing !== null && available;
  useLayoutEffect(() => {
    if (editing) input.current?.focus({ preventScroll: true });
  }, [editing]);
  function finish(query: string) {
    onChange(query ? { query, editing: null } : null);
    onDone();
  }
  const removeLabel = zh ? "移除网页查询" : "Remove web query";
  const editLabel = zh ? "编辑网页查询" : "Edit web query";
  const displayedQuery = source.query || source.editing || "";
  if (!editing) return <div className={styles.chip} role="group" aria-label={zh ? "网页来源" : "Web source"}>
    <button type="button" className={styles.edit} disabled={disabled || !available} aria-label={editLabel}
      aria-describedby={note} title={displayedQuery}
      onClick={() => onChange({ ...source, editing: source.query })}>
      <Globe size={15} aria-hidden/><span id={note}>{displayedQuery}</span>
      {available && <Pencil size={12} aria-hidden/>}
    </button>
    <button type="button" className={styles.remove} disabled={disabled} aria-label={removeLabel} title={removeLabel} onClick={() => finish("")}><X size={15} aria-hidden/></button>
  </div>;
  const query = source.editing?.trim() ?? "";
  const overflow = Array.from(query).length > 500;
  const apply = () => { if (query && !overflow && !disabled) finish(query); };
  return <div className={styles.editor} role="group" aria-label={zh ? "查网页" : "Search the web"}>
    <label><Globe size={15} aria-hidden/>{zh ? "网页搜索关键词" : "Web search keywords"}
      <input ref={input} type="text" value={source.editing ?? ""} aria-describedby={note} aria-invalid={overflow || undefined}
        disabled={disabled} onChange={event => onChange({ ...source, editing: event.target.value })}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") { event.preventDefault(); apply(); }
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(source.query); }
        }} />
    </label>
    <small id={note}>{zh ? "发送本条消息时，仅用这些关键词搜索公开网页。" : "Only these keywords are used to search the public web when you send this message."}
      {overflow && (zh ? " 最多 500 个字符。" : " Use up to 500 characters.")}</small>
    <div className={styles.actions}>
      <button type="button" className="button secondary" disabled={disabled} onClick={() => finish(source.query)}>{zh ? "取消" : "Cancel"}</button>
      <button type="button" className="button primary" disabled={!query || overflow || disabled} onClick={apply}>{zh ? "应用" : "Apply"}</button>
    </div>
  </div>;
}
