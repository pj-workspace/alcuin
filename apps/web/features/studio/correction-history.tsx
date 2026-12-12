"use client";

import { ArrowRight, ArrowUpRight, ChevronRight, Columns2, History, X } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "./attachments/use-attachment-dialog";
import motion from "./attachments/attachment-dialog-motion.module.css";
import { ComparisonDialog } from "./reply-comparison";
import { exactReplacement, type buildReplyCorrectionHistory, type ReplyCorrectionRecord } from "./reply-correction-history";
import { correctionPassage } from "./reply-correction-preview";
import { ReplaceCorrectedQuote, type CorrectionDraft } from "./replace-corrected-quote";
import styles from "./correction-history.module.css";

type HistoryScope = {
  threadId: string;
  history: ReturnType<typeof buildReplyCorrectionHistory>;
  onCopy(text: string): void | Promise<void>;
};
export const CorrectionHistoryContext = createContext<HistoryScope | null>(null);

type Entry = { runId: string; draft?: never } | { draft: CorrectionDraft; runId?: never };

export function CorrectionHistory({ runId, draft }: Entry) {
  const scope = useContext(CorrectionHistoryContext);
  const zh = useI18n().locale === "zh";
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const part = draft?.item.snapshot;
  const matching = useMemo(() => {
    if (!scope) return [];
    if (part) return scope.history.forPassage(part);
    return opener && runId ? scope.history.forReply(runId) : [];
  }, [scope, part, opener, runId]);
  if (!scope) return null;
  const count = draft ? matching.length : scope.history.count(runId);
  if (!count) return null;
  const label = draft ? (zh ? "这段有更正" : "Correction available")
    : zh ? `查看 ${count} 次更正` : count === 1 ? "View 1 correction" : `View ${count} corrections`;
  return <>
    <button type="button" className={styles.entry} data-draft={draft ? "" : undefined} data-correction-history="" aria-haspopup="dialog"
      onClick={event => setOpener(event.currentTarget)}>
      <History aria-hidden size={15}/>{label}<ChevronRight size={14} aria-hidden />
    </button>
    {opener && matching.length > 0 && createPortal(<HistoryDialog scope={scope} draft={draft}
      records={matching} trigger={opener} zh={zh} onClose={() => setOpener(null)} />, document.body)}
  </>;
}

function Passage({ record, zh }: { record: ReplyCorrectionRecord; zh: boolean }) {
  const { original, revised, reference } = record;
  const passage = useMemo(() => correctionPassage(original, reference, zh, true), [original, reference, zh]);
  const replacement = useMemo(() => exactReplacement(record), [record]);
  if (!passage) return null;
  return <>
    <blockquote dir="auto">
      {passage.before}
      {replacement ? <span className={styles.change}>
        <del>{passage.excerpt}</del><ArrowRight size={14} aria-hidden /><ins>{replacement}</ins>
      </span> : <mark>{passage.excerpt}</mark>}
      {passage.after}
    </blockquote>
    {original.assistantText === revised.assistantText &&
      <small>{zh ? "两次回答的正文相同" : "Both replies have the same text"}</small>}
  </>;
}

function HistoryDialog({ scope, records, trigger, draft, zh, onClose }: {
  scope: HistoryScope; records: readonly ReplyCorrectionRecord[]; draft?: CorrectionDraft;
  trigger: HTMLButtonElement; zh: boolean; onClose(): void;
}) {
  const { onCopy, threadId } = scope;
  const { dialog, close, closing } = useAttachmentDialog(trigger, onClose);
  const [comparing, setComparing] = useState<{ runId: string; button: HTMLButtonElement } | null>(null);
  const current = records.find(r => r.revised.runId === comparing?.runId);
  const titleId = useId();
  const fromRun = records[0].original.runId!;
  const number = new Map(records.map((record, index) => [record.revised.runId, index + 1]));
  const time = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  }), [zh]);
  return <>
    <dialog ref={dialog} aria-labelledby={titleId} className={styles.dialog + " " + motion.dialog}
      data-closing={closing || undefined} data-comparing={!!current || undefined}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }} onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className={styles.sheet}>
        <header>
          <History size={18} aria-hidden/>
          <h2 id={titleId}>{zh ? "更正记录" : "Correction history"}</h2>
          <button type="button" onClick={close} aria-label={zh ? "关闭" : "Close"}><X size={18} aria-hidden /></button>
        </header>
        {draft && <p className={styles.hint}>{zh ? "草稿仍在引用原文。你可以保留它，也可以从新回答中重新选段。"
          : "Your draft still quotes the original. Keep it or choose a passage from a new reply."}</p>}
        <ol>
          {records.map((record, index) => {
            const { revised, original } = record;
            const parent = number.get(original.runId);
            const runId = revised.runId!;
            return <li key={runId} data-correction-result={runId}>
              <div className={styles.meta}>
                {records.length > 1 && <span>{zh ? `第 ${index + 1} 次` : `Correction ${index + 1}`}</span>}
                <time dateTime={revised.createdAt}>{time.format(new Date(revised.createdAt))}</time>
              </div>
              {records.length > 1 && <small>{parent
                ? (zh ? `接着第 ${parent} 次的回答修改` : `Based on correction ${parent}`)
                : (zh ? "基于原回答" : "Based on the original")}</small>}
              <p dir="auto">{revised.input}</p>
              <Passage record={record} zh={zh} />
              <div className={styles.actions}>
                <button type="button" aria-haspopup="dialog" onClick={event => setComparing({ runId, button: event.currentTarget })}>
                  <Columns2 aria-hidden size={15}/>{zh ? "对比回答" : "Compare replies"}
                </button>
                <Link scroll={false} onNavigate={onClose} href={{ pathname: "/studio", query: {
                  thread: threadId, run: runId, speaker: "assistant", fromThread: threadId, fromRun, fromSpeaker: "assistant",
                } }}>
                  {zh ? "查看新回答" : "View new reply"}<ArrowUpRight size={15} aria-hidden />
                </Link>
                {draft && <ReplaceCorrectedQuote draft={draft} record={record} onReplaced={key => {
                  onClose();
                  draft.onReplaced(key);
                }}/>}
              </div>
            </li>;
          })}
        </ol>
      </div>
    </dialog>
    {current && comparing && <ComparisonDialog original={current.original} revised={current.revised} threadId={threadId}
      title={zh ? "对比回答" : "Compare replies"} trigger={comparing.button} onCopy={onCopy}
      onBackToCorrections={() => setComparing(null)} onClose={onClose}/>}
  </>;
}
