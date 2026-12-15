"use client";

import type { Thread } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { Check, Pencil, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { composerDraftKey } from "@/features/studio/composer-draft-store";
import { usePlanLabel } from "@/features/studio/tasks/use-plan-recovery";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { DraftThreadButton } from "./draft-thread-button";
import { ThreadTitle } from "./thread-title";
import { threadTitleStatus, threadTitleText } from "./thread-title-model";
import styles from "./conversation-history-row.module.css";

export function ConversationHistoryRow({ thread, active, editing, chooseToRename, onStartEditing, onFinishEditing, onSelect, onUpdated }: {
  thread: Thread;
  active: boolean;
  editing: boolean;
  chooseToRename: boolean;
  onStartEditing: (threadId: string) => void;
  onFinishEditing: () => void;
  onSelect: (thread: Thread) => void;
  onUpdated: (thread: Thread) => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const action = zh ? "重命名会话" : "Rename conversation";
  const planLabel = usePlanLabel(thread);
  const saveLabel = zh ? "保存标题" : "Save title";
  const [draft, setDraft] = useState("");
  const [expected, setExpected] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [saved, setSaved] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const session = useRef(0);
  const restoreFocus = useRef(false);
  const editFromRow = useRef(false);
  const feedbackId = useId();
  const titleId = useId();
  const title = draft.trim();
  const tooLong = Array.from(title).length > 120;
  const error = tooLong ? (zh ? "标题最多 120 个字符。" : "Use up to 120 characters.") : feedback;

  useEffect(() => {
    session.current += 1;
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (restoreFocus.current) {
      const target = editFromRow.current ? row.current?.querySelector<HTMLButtonElement>(".thread-row") : trigger.current;
      target?.focus({ preventScroll: true });
      restoreFocus.current = false;
    }
  }, [editing]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2000);
    return () => window.clearTimeout(timer);
  }, [saved]);

  function startEditing(fromRow = false) {
    editFromRow.current = fromRow;
    setDraft(threadTitleStatus(thread) === "ready" ? thread.title : thread.display_title ?? "");
    setExpected(thread.title);
    setFeedback("");
    setSaved(false);
    onStartEditing(thread.id);
  }

  function finishEditing() {
    restoreFocus.current = Boolean(row.current?.contains(document.activeElement));
    onFinishEditing();
  }

  async function save() {
    if (saving || !title || tooLong) return;
    const requestSession = session.current;
    setSaving(true);
    setFeedback("");
    try {
      const updated = await alcuinApi.renameThread(thread.id, title, expected, AbortSignal.timeout(12_000));
      onUpdated(updated);
      if (requestSession !== session.current) return;
      setSaved(true);
      finishEditing();
    } catch (reason) {
      if (requestSession !== session.current) return;
      if (reason instanceof AlcuinApiError && reason.status === 409) {
        try {
          const latest = await alcuinApi.getThreadTitle(thread.id, AbortSignal.timeout(12_000));
          onUpdated(latest);
          if (requestSession !== session.current) return;
          setExpected(latest.title);
          const current = threadTitleText(latest, locale);
          setFeedback(zh ? `当前标题已改为「${current}」。再次保存可使用你输入的标题。`
            : `The title changed to “${current}”. Save again to use your title.`);
        } catch {
          if (requestSession !== session.current) return;
          setFeedback(zh ? "标题已变更，暂时无法读取。请重试。" : "The title changed. Couldn’t load it. Please retry.");
        }
      } else if (reason instanceof AlcuinApiError && reason.status === 422) {
        setFeedback(zh ? "请换一个单行标题，并移除其中的密钥或控制字符。"
          : "Choose a single-line title without credentials or control characters.");
      } else {
        setFeedback(zh ? "标题保存失败，请重试。" : "Couldn’t save the title. Please retry.");
      }
    } finally {
      setSaving(false);
    }
  }

  return <div className={styles.row} ref={row} data-thread-id={thread.id}>
    {!editing ? <>
      <DraftThreadButton type="button" className={active ? "thread-row active" : "thread-row"}
        aria-current={active ? "page" : undefined} onClick={() => { if (chooseToRename) startEditing(true); else onSelect(thread); }}
        aria-keyshortcuts="F2" onKeyDown={event => {
          if (event.key === "F2") { event.preventDefault(); startEditing(true); }
        }}
        hasPlan={planLabel !== null} draftScope={composerDraftKey(thread.workspace_id, thread.agent_id, thread.id)}>
        <ThreadTitle thread={thread} id={titleId} planLabel={planLabel} />
      </DraftThreadButton>
      <button type="button" ref={trigger} className={styles.rename} aria-label={action} aria-describedby={titleId}
        title={`${action} · ${threadTitleText(thread, locale, planLabel)}`} data-saved={saved} onClick={() => startEditing()}>
        {saved ? <Check size={15} /> : <Pencil size={14} />}
      </button>
    </> : <form className={styles.editor} aria-busy={saving}
      onSubmit={event => { event.preventDefault(); void save(); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          if (event.key === "Escape" || event.key === "Enter") event.stopPropagation();
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!saving) finishEditing();
        }
      }}>
      <input ref={input} value={draft} readOnly={saving} aria-label={zh ? "会话标题" : "Conversation title"}
        aria-describedby={error ? feedbackId : undefined} aria-invalid={tooLong || undefined}
        onChange={event => setDraft(event.target.value)} />
      <button type="submit" aria-label={saveLabel} title={saveLabel} aria-disabled={saving || !title || tooLong}>
        {saving ? <span className="micro-loader" /> : <Check size={16} />}
      </button>
      <button type="button" aria-label={t("Cancel")} title={t("Cancel")} aria-disabled={saving}
        onClick={() => { if (!saving) finishEditing(); }}><X size={15} /></button>
      {error && <p role="alert" id={feedbackId}>{error}</p>}
    </form>}
    <span className={styles.srOnly} role="status">{saving ? t("Saving…") : saved ? t("Saved") : ""}</span>
  </div>;
}
