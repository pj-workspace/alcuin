"use client";

import type { AnswerUpdateMessagePart } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { ArrowRight, ArrowDownRight, History, PencilLine, GitCompareArrows } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { AddCitationReference } from "../citations/citation-followup";
import type { CitationSource } from "../citations/citation-model";
import { AnswerHistoryDialog } from "./answer-history-dialog";
import { AnswerHistoryContext } from "./answer-history-context";
import { answerEntries } from "./answer-history";
import styles from "./answer-update.module.css";

type SendUpdate = (target: AnswerUpdateMessagePart, value: string, accepted: (runId: string) => void) => Promise<void>;
export const SendAnswerUpdate = createContext<SendUpdate | null>(null);

export function AnswerActions({ source, original, editable }: {
  source: CitationSource; original: string; editable: boolean;
}) {
  const history = useContext(AnswerHistoryContext);
  const send = useContext(SendAnswerUpdate);
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const zh = useI18n().locale === "zh";
  const receipt = source.answerReference;
  if (!receipt) return null;
  const target: AnswerUpdateMessagePart = {
    type: "answer_update", run_id: receipt.runId, input_id: receipt.inputId, event_id: source.eventId, question: receipt.question,
  };
  const latest = answerEntries(history, receipt.threadId, target).at(-1);
  return <>
    {latest?.runId && <div className={styles.history}>
      <Link className={styles.latest} scroll={false}
        href={{ pathname: "/studio", query: { thread: receipt.threadId, run: latest.runId, speaker: "user",
          fromThread: receipt.threadId, fromRun: receipt.runId, fromSpeaker: "assistant" } }}>
        <ArrowDownRight size={15} aria-hidden />
        <span>{zh ? "已更正，查看最新回答" : "Updated · View latest answer"}</span>
      </Link>
      <AnswerHistoryButton target={target} threadId={receipt.threadId} />
    </div>}
    <div className={styles.actions}>
      <AddCitationReference source={source} originalAnswer={!!latest} />
      {editable && <button type="button" className={styles.edit} disabled={!send} aria-haspopup="dialog"
        onClick={event => setTrigger(event.currentTarget)}>
        <PencilLine size={14} aria-hidden />{zh ? "更正回答" : "Update answer"}
      </button>}
    </div>
    {trigger && createPortal(<Editor trigger={trigger} target={target} previous={latest?.text ?? original}
      onClose={() => setTrigger(null)} send={send} />, document.body)}
  </>;
}

export function AnswerHistoryButton({ target, threadId, fromUpdate, compareFrom, fromReply }: {
  target: AnswerUpdateMessagePart; threadId: string; fromUpdate?: string; compareFrom?: string; fromReply?: string;
}) {
  const entries = answerEntries(useContext(AnswerHistoryContext), threadId, target);
  const send = useContext(SendAnswerUpdate);
  const zh = useI18n().locale === "zh";
  const [panel, setPanel] = useState<{ trigger: HTMLButtonElement; prefill?: string } | null>(null);
  const current = entries.at(-1);
  const position = fromUpdate ? entries.findIndex(entry => entry.runId === fromUpdate) : 0;
  if (!current || position < 0) return fromUpdate ? <span>{zh ? "更正回答" : "Updated answer"}</span> : null;
  const label = zh ? "回答记录" : "Answer history";
  const action = compareFrom ? (zh ? "对比最新回答" : "Compare with latest") : label;
  const title = !fromUpdate ? label : current.runId === fromUpdate ? (zh ? "最新回答" : "Latest answer")
    : (zh ? `第 ${position} 次更正` : `Update ${position}`);
  const dismiss = () => setPanel(null);
  return <>
    <button className={styles.historyButton} type="button" aria-label={action} title={action} aria-haspopup="dialog"
      data-update={Boolean(fromUpdate)} onClick={event => setPanel({ trigger: event.currentTarget })}>
      {compareFrom ? <><GitCompareArrows size={15} aria-hidden/>{action}</> : <><History size={15} aria-hidden/>{title}</>}
    </button>
    {panel && createPortal(panel.prefill === undefined
      ? <AnswerHistoryDialog trigger={panel.trigger} entries={entries} target={target} threadId={threadId}
          fromUpdate={fromUpdate} compareFrom={compareFrom} fromReply={fromReply} label={label} onClose={dismiss}
          onReuse={send ? prefill => setPanel({ trigger: panel.trigger, prefill }) : undefined} />
      : <Editor trigger={panel.trigger} target={target} previous={current.text} prefill={panel.prefill}
          onClose={dismiss} send={send} />, document.body)}
  </>;
}

function Editor({ trigger, target, previous, prefill, onClose, send }: {
  prefill?: string;
  trigger: HTMLButtonElement; target: AnswerUpdateMessagePart; previous: string; onClose(): void; send: SendUpdate | null;
}) {
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onClose);
  const id = useId();
  const zh = useI18n().locale === "zh";
  const [value, setValue] = useState(prefill ?? previous);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const length = Array.from(value).length;
  const valid = !!send && !!value.trim() && value.trim() !== previous.trim() && length <= 4000;
  async function submit() {
    if (closing || lock.current || !valid || !send) return;
    lock.current = true;
    setBusy(true);
    setError("");
    let accepted = false;
    try {
      await send(target, value.trim(), runId => {
        accepted = true;
        closeThen(() => {
          onClose();
          requestAnimationFrame(() => {
            // Don't steal focus if the user has already moved on to their next message.
            if (document.activeElement !== document.body && document.activeElement !== trigger) return;
            document.querySelector<HTMLElement>(
              `.conversation-turn[data-run-id="${CSS.escape(runId)}"] .user-turn`,
            )?.focus({ preventScroll: true });
          });
        });
      });
      if (!accepted) setError(zh ? "请等当前回复结束后再试。" : "Wait for the current reply to finish, then try again.");
    } catch (cause) {
      if (accepted) return;
      if (cause instanceof AlcuinApiError && cause.detail === "Do not include credentials in an answer") {
        setError(zh ? "请移除密码或密钥后再提交。" : "Remove passwords or keys before sending.");
      } else {
        setError(zh ? "未能确认更正。请先检查对话，再决定是否重试。" : "Couldn’t confirm this update. Check the conversation before retrying.");
      }
    } finally {
      if (!accepted) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  return <dialog ref={dialog} className={styles.dialog} data-closing={closing} aria-labelledby={id}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    onClick={event => { if (!busy && event.target === event.currentTarget) close(); }}>
    <form onSubmit={event => { event.preventDefault(); void submit(); }} aria-busy={busy}>
      <header><PencilLine size={17} aria-hidden /><h2 id={id}>{zh ? "更正回答" : "Update answer"}</h2></header>
      <label htmlFor={id + "-answer"} dir="auto">{target.question}</label>
      <textarea id={id + "-answer"} autoFocus rows={4} dir="auto" readOnly={busy} value={value}
        aria-describedby={id + "-hint"} aria-invalid={length > 4000} onChange={event => { setValue(event.target.value); setError(""); }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            void submit();
          }
        }} />
      <div className={styles.hint} id={id + "-hint"}>
        <p>{prefill !== undefined ? (zh ? "已填入以前的回答。确认后，它会成为最新要求，AI 将重新回复。"
          : "Review this earlier answer. Confirm to use it as your latest instruction and get a new reply.")
          : zh ? "原回答会保留。AI 将根据这次更正重新回复。请勿填写密码或密钥。"
          : "You’ll get a new reply. Your earlier answer stays in the chat. Keep passwords and keys out."}</p>
        {length >= 3600 && <span data-limit={length > 4000}>{length}/4000</span>}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="button secondary" disabled={busy} onClick={close}>{zh ? "取消" : "Cancel"}</button>
        <button type="submit" className="button dark" disabled={busy || !valid}>
          {busy ? (zh ? "正在更新…" : "Updating…") : (zh ? "更新并重新回答" : "Update and reply")}
          {!busy && <ArrowRight size={15} aria-hidden />}
        </button>
      </footer>
    </form>
  </dialog>;
}
