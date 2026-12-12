"use client";

import type { ReplyCorrectionInput } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ArrowUp, LoaderCircle, PencilLine } from "lucide-react";
import { createContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import motion from "./attachments/attachment-dialog-motion.module.css";
import { useAttachmentDialog } from "./attachments/use-attachment-dialog";
import { correctionPassage, canCorrectReply } from "./reply-correction-preview";
import { credentialValue } from "./shared/draft-credentials";
import type { ConversationTurn } from "./thread-session-reducer";
import { useQuoteViewport } from "./use-quote-viewport";
import styles from "./reply-correction.module.css";

type Selection = { runId: string; start: number; end: number; excerpt: string };
type Editor = { trigger: HTMLButtonElement; selection: Selection; threadId: string };
type Entry = {
  canCorrect(runId: string): boolean;
  open(selection: Selection, trigger: HTMLButtonElement): void;
};
export type SendReplyCorrection = (source: ReplyCorrectionInput, instruction: string,
  accepted: (runId: string) => void) => Promise<void>;

export const ReplyCorrectionContext = createContext<Entry | null>(null);

export function ReplyCorrections({ children, threadId, turns, send }: {
  children: ReactNode; threadId: string | null; turns: ConversationTurn[]; send: SendReplyCorrection | null;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const entry = useMemo<Entry | null>(() => {
    if (!threadId || !send) return null;
    return {
      canCorrect: id => canCorrectReply(turns.find(turn => turn.runId === id)),
      open(selection, trigger) {
        if (!canCorrectReply(turns.find(turn => turn.runId === selection.runId))) return;
        setEditor({ trigger, selection, threadId });
      },
    };
  }, [send, threadId, turns]);
  const original = editor && turns.find(turn => turn.runId === editor.selection.runId);
  return <ReplyCorrectionContext.Provider value={entry}>
    {children}
    {editor && editor.threadId === threadId && original && createPortal(
      <CorrectionDialog editor={editor} turn={original} send={send} onClose={() => setEditor(null)} />, document.body)}
  </ReplyCorrectionContext.Provider>;
}

function CorrectionDialog({ editor, turn, send, onClose }: {
  editor: Editor; turn: ConversationTurn; send: SendReplyCorrection | null; onClose(): void;
}) {
  const { selection, trigger, threadId } = editor;
  const zh = useI18n().locale === "zh";
  const id = useId();
  const { dialog, closeThen, close, closing } = useAttachmentDialog(trigger, onClose);
  useQuoteViewport(dialog);
  const passage = useMemo(() => correctionPassage(turn, selection, zh), [turn, selection, zh]);
  const preview = useRef<HTMLQuoteElement>(null);
  useLayoutEffect(() => {
    const box = preview.current;
    const mark = box?.querySelector("mark");
    if (!box || !mark) return;
    // Keep the selected words visible when multi-line context or the soft
    // keyboard shortens the preview. Leave the conversation scroll untouched.
    const reveal = () => {
      const rect = mark.getBoundingClientRect();
      const offset = rect.top - box.getBoundingClientRect().top;
      const space = box.clientHeight - rect.height;
      if (offset < 0 || offset > space) box.scrollTop += offset - Math.max(0, space / 2);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(box);
    return () => observer.disconnect();
  }, [passage]);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const instruction = value.trim();
  const size = Array.from(instruction).length;
  const sensitive = credentialValue(instruction);
  const unavailable = zh ? "无法核对所选原文。请检查回复后重新选择。" : "Couldn’t verify the passage. Check the reply and select it again.";
  const warning = !passage ? unavailable : sensitive
    ? (zh ? "请移除密码或密钥后再发送。" : "Remove passwords or keys before sending.") : error;
  const valid = !!passage && !!send && size > 0 && size <= 2000 && !sensitive;
  async function submit() {
    if (!send || !valid || lock.current || closing) return;
    lock.current = true;
    setError("");
    setBusy(true);
    let accepted = false;
    try {
      await send({
        thread_id: threadId, run_id: selection.runId, role: "assistant",
        start: selection.start, end: selection.end, excerpt: selection.excerpt,
      }, instruction, runId => {
        accepted = true;
        closeThen(() => {
          onClose();
          requestAnimationFrame(() => {
            if (document.activeElement !== document.body && document.activeElement !== trigger) return;
            document.querySelector<HTMLElement>(
              `.conversation-turn[data-run-id="${CSS.escape(runId)}"] .user-turn`,
            )?.focus({ preventScroll: true });
          });
        });
      });
      if (!accepted) setError(zh ? "请等当前回复结束后再试。" : "Wait for the current reply to finish and try again.");
    } catch (cause) {
      if (accepted) return;
      const rejected = cause instanceof AlcuinApiError && cause.detail && typeof cause.detail === "object" &&
        "code" in cause.detail && cause.detail.code === "reply_correction_unavailable";
      setError(rejected ? unavailable : zh ? "未能确认是否已发送。请先检查对话，再决定是否重试。"
        : "Couldn’t confirm delivery. Check the conversation before retrying.");
    } finally {
      if (!accepted) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return <dialog ref={dialog} className={`${styles.dialog} ${motion.dialog}`} data-closing={closing || undefined}
    aria-labelledby={id} onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    onClick={event => { if (!busy && event.target === event.currentTarget && !value) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
      <h2 id={id}><PencilLine size={18} aria-hidden />{zh ? "更正这段" : "Correct passage"}</h2>
      {passage && <blockquote dir="auto" className={styles.preview} ref={preview}>
        {passage.before}<mark data-correction-excerpt="">{passage.excerpt}</mark>{passage.after}
      </blockquote>}
      <label htmlFor={id + "-change"}>{zh ? "应该怎么改？" : "What should change?"}</label>
      <textarea autoFocus id={id + "-change"} dir="auto" rows={3} value={value} readOnly={busy}
        placeholder={zh ? "说明哪里有误，或直接写出正确的内容" : "Describe the issue or give the correct wording"}
        aria-invalid={size > 2000 || sensitive} aria-describedby={id + "-hint"} onChange={event => {
          setError(""); setValue(event.target.value);
        }} onKeyDown={event => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault(); void submit();
          }
        }} />
      <div id={id + "-hint"} className={styles.hint}>
        <span>{zh ? "保留原回复，生成后可对比变化。" : "The original stays here for comparison."}</span>
        {size >= 1800 && <span data-over={size > 2000}>{size} / 2000</span>}
      </div>
      {warning && <p role="alert">{warning}</p>}
      <footer>
        <button type="button" disabled={busy} onClick={close}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit" disabled={!valid || busy} aria-keyshortcuts="Control+Enter Meta+Enter">
          {busy ? (zh ? "正在发送…" : "Sending…") : (zh ? "更正并重新回答" : "Correct and reply")}
          {busy ? <LoaderCircle size={16} aria-hidden /> : <ArrowUp size={16} aria-hidden />}
        </button>
      </footer>
    </form>
  </dialog>;
}
