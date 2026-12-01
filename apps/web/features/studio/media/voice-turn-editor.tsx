"use client";

import { Check, ChevronDown, PencilLine, RotateCcw } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { effectiveVoiceText, type VoiceExcerpt } from "./voice-excerpt";
import styles from "./voice-turn-editor.module.css";

type Props = {
  turn: VoiceExcerpt["turns"][number];
  locale: string;
  editing: boolean;
  disabled?: boolean;
  selectionInputId?: string;
  onEditingChange: (editing: boolean) => void;
  onCorrection: (correction: string | undefined) => void;
};

export function VoiceTurnEditor({ turn, locale, editing, disabled, selectionInputId, onEditingChange, onCorrection }: Props) {
  const zh = locale === "zh";
  const effective = effectiveVoiceText(turn);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const id = useId();
  const empty = !draft.trim();
  useLayoutEffect(() => {
    if (editing) input.current?.focus();
    else if (returnFocus.current) {
      trigger.current?.focus({ preventScroll: true });
      returnFocus.current = false;
    }
  }, [editing]);

  function finish() {
    returnFocus.current = true;
    setDraft("");
    onEditingChange(false);
  }

  function save() {
    const value = draft.trim();
    if (!value) return;
    if (draft !== effective) onCorrection(value === turn.text ? undefined : value);
    finish();
  }

  return <div className={styles.editor} data-editing={editing || undefined}
    onKeyDown={event => {
      if (!editing || event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" || (event.key === "Enter" && (event.ctrlKey || event.metaKey))) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") finish();
        else save();
      }
    }}>
    {editing ? <>
      <label className={styles.fieldLabel} htmlFor={id}>{zh ? "转写文本" : "Transcript text"}</label>
      <textarea id={id} ref={input} rows={3} value={draft} aria-invalid={empty} aria-describedby={empty ? id + "-empty" : undefined} onChange={event => setDraft(event.target.value)} />
      {empty && <small id={id + "-empty"}>{zh ? "想略过这条发言？取消校对后，取消勾选即可。" : "To omit this turn, cancel the edit and deselect it."}</small>}
      <div className={styles.actions}>
        <button type="button" className={styles.save} disabled={!draft.trim()} onClick={save}>{zh ? "保存" : "Save"}</button>
        <button type="button" onClick={finish}>{zh ? "取消" : "Cancel"}</button>
      </div>
    </> : <>
      <p id={selectionInputId ? selectionInputId + "-words" : undefined}>{selectionInputId ? <label htmlFor={selectionInputId}>{effective}</label> : effective}</p>
      <div className={styles.actions}>
        {turn.correction !== undefined && <span className={styles.reviewed}><Check size={13} aria-hidden/>{zh ? "已校对" : "Reviewed"}</span>}
        <button type="button" ref={trigger} aria-describedby={selectionInputId ? selectionInputId + "-words" : undefined} disabled={disabled} onClick={() => { setDraft(effective); onEditingChange(true); }}>
          <PencilLine size={14} aria-hidden/>{zh ? "校对转写" : "Edit transcript"}
        </button>
        {turn.correction !== undefined && <button type="button" disabled={disabled} onClick={() => {
          onCorrection(undefined);
          trigger.current?.focus({ preventScroll: true });
        }}><RotateCcw size={14} aria-hidden/>{zh ? "恢复初始转写" : "Restore original"}</button>}
      </div>
    </>}
    {(editing || turn.correction !== undefined) && <details>
      <summary><ChevronDown size={14} aria-hidden/>{zh ? "初始转写" : "Original transcript"}</summary>
      <p>{turn.text}</p>
    </details>}
  </div>;
}
