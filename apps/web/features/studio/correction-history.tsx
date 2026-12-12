"use client";

import { ArrowRight, ArrowUpRight, ChevronLeft, ChevronRight, Columns2, History, MessagesSquare, RotateCw, X } from "lucide-react";
import type { MessageReferencePart } from "@alcuin/contracts";
import Link from "next/link";
import { createContext, useContext, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "./attachments/use-attachment-dialog";
import motion from "./attachments/attachment-dialog-motion.module.css";
import { ComparisonDialog } from "./reply-comparison";
import { exactReplacement, type buildReplyCorrectionHistory, type ReplyCorrectionRecord } from "./reply-correction-history";
import { correctionPassage } from "./reply-correction-preview";
import { QuoteUpdatedReply, type SentQuote } from "./quote-updated-reply";
import { ReplaceCorrectedQuote, type CorrectionDraft } from "./replace-corrected-quote";
import { draftThreadId, messagePointerKey } from "./composer-draft-store";
import { useCorrectionPair, useCrossChatCorrections, type ExternalSelection } from "./use-cross-chat-corrections";
import styles from "./correction-history.module.css";

type HistoryScope = {
  threadId: string;
  history: ReturnType<typeof buildReplyCorrectionHistory>;
  onCopy(text: string): void | Promise<void>;
};
export const CorrectionHistoryContext = createContext<HistoryScope | null>(null);

type Entry =
  | { runId: string; draft?: never; sent?: never }
  | { draft: CorrectionDraft; sent?: never; runId?: never }
  | { sent: SentQuote; draft?: never; runId?: never };

export function CorrectionHistory({ runId, draft, sent }: Entry) {
  const scope = useContext(CorrectionHistoryContext);
  const zh = useI18n().locale === "zh";
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const part = sent?.part ?? draft?.item.snapshot;
  const matching = useMemo(() => {
    if (!scope) return [];
    if (part) return scope.history.forPassage(part);
    return opener && runId ? scope.history.forReply(runId) : [];
  }, [scope, part, opener, runId]);
  const destination = draft ? draftThreadId(draft.draftKey) : sent?.destination;
  if (part && part.thread_id !== destination) {
    return <ExternalNotice key={JSON.stringify([draft?.draftKey ?? destination, messagePointerKey(part)])} part={part} draft={draft} sent={sent} zh={zh}/>;
  }
  if (!scope) return null;
  const count = draft || sent ? matching.length : scope.history.count(runId);
  if (!count) return null;
  const label = draft || sent ? (zh ? "这段有更正" : "Correction available")
    : zh ? `查看 ${count} 次更正` : count === 1 ? "View 1 correction" : `View ${count} corrections`;
  return <>
    <button type="button" className={styles.entry} data-draft={draft ? "" : undefined} data-sent={sent ? "" : undefined} data-correction-history="" aria-expanded={!!opener} aria-haspopup="dialog"
      onClick={event => setOpener(event.currentTarget)}>
      <History aria-hidden size={15}/>{label}<ChevronRight size={14} aria-hidden />
    </button>
    {opener && matching.length > 0 && createPortal(<HistoryDialog threadId={scope.threadId} onCopy={scope.onCopy} draft={draft} sent={sent}
      records={matching} trigger={opener} zh={zh} onClose={() => setOpener(null)} />, document.body)}
  </>;
}

function ExternalNotice({ part, draft, sent, zh }: {
  part: MessageReferencePart; draft?: CorrectionDraft; sent?: SentQuote; zh: boolean;
}) {
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const { hits, retry } = useCrossChatCorrections(part, !!opener);
  if (hits === null) return <button type="button" className={styles.entry} data-draft={draft ? "" : undefined} data-sent={sent ? "" : undefined} onClick={retry}>
    <RotateCw size={14} aria-hidden />{zh ? "重新检查更正" : "Retry correction check"}
  </button>;
  if (!hits?.length) return null;
  return <>
    <button type="button" className={styles.entry} data-draft={draft ? "" : undefined} data-sent={sent ? "" : undefined} data-correction-history="" aria-expanded={!!opener} aria-haspopup="dialog"
      onClick={event => setOpener(event.currentTarget)}>
      <History aria-hidden size={15}/>{zh ? "这段有更正" : "Correction available"}<ChevronRight size={14} aria-hidden />
    </button>
    {opener && createPortal(<HistoryDialog threadId={part.thread_id} onCopy={text => navigator.clipboard.writeText(text)}
      external={{ part, hits }} draft={draft} sent={sent} trigger={opener} zh={zh} onClose={() => setOpener(null)}/>, document.body)}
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

function HistoryDialog({ threadId, onCopy, records: local, external, trigger, draft, sent, zh, onClose }: {
  threadId: string; onCopy: HistoryScope["onCopy"]; records?: readonly ReplyCorrectionRecord[];
  external?: ExternalSelection; draft?: CorrectionDraft; sent?: SentQuote;
  trigger: HTMLButtonElement; zh: boolean; onClose(): void;
}) {
  const pair = useCorrectionPair(external);
  const records = local ?? (pair.record ? [pair.record] : []);
  const { dialog, close, closing } = useAttachmentDialog(trigger, onClose);
  const [comparing, setComparing] = useState<{ runId: string; button: HTMLButtonElement } | null>(null);
  const current = records.find(r => r.revised.runId === comparing?.runId);
  const titleId = useId();
  const fromRun = records[0]?.original.runId;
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
        {external && <>
          <div className={styles.source}>
            <MessagesSquare size={15} aria-hidden/>
            <strong dir="auto" title={external.part.thread_title}>{external.part.thread_title}</strong>
            {pair.total > 1 && <div className={styles.pager}>
              <button type="button" aria-label={zh ? "上一次更正" : "Previous correction"} disabled={!pair.index}
                onClick={() => pair.move(pair.index - 1)}><ChevronLeft size={16} aria-hidden/></button>
              <span aria-live="polite">{pair.index + 1} / {pair.total}</span>
              <button type="button" aria-label={zh ? "下一次更正" : "Next correction"} disabled={pair.index === pair.total - 1}
                onClick={() => pair.move(pair.index + 1)}><ChevronRight size={16} aria-hidden/></button>
            </div>}
          </div>
        </>}
        {sent ? <p className={styles.hint}>{zh ? "已发消息不变。可引用新内容追问。"
          : "Keep the original message and quote the update in a follow-up."}</p>
          : external ? <p className={styles.hint}>{zh ? "只改当前草稿，原对话和收藏不变。"
            : "Only your draft changes. Your chat and saved passages stay intact."}</p>
          : draft && <p className={styles.hint}>{zh ? "草稿仍在引用原文。你可以保留它，也可以从新回答中重新选段。"
          : "Your draft still quotes the original. Keep it or choose a passage from a new reply."}</p>}
        {external && !pair.record ? <div className={styles.pending} role="status">
          {pair.record === null ? <>
            <span>{zh ? "暂时无法核对这两条回答。" : "Couldn’t verify both replies."}</span>
            <button type="button" onClick={pair.retry}><RotateCw aria-hidden size={14}/>{zh ? "重试" : "Retry"}</button>
          </> : <span>{zh ? "正在核对原文和新回答…" : "Checking both replies…"}</span>}
        </div> : <ol>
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
                {!external && !sent && <Link scroll={false} onNavigate={onClose} href={{ pathname: "/studio", query: {
                  thread: threadId, run: runId, speaker: "assistant", fromThread: threadId, fromRun, fromSpeaker: "assistant",
                } }}>
                  {zh ? "查看新回答" : "View new reply"}<ArrowUpRight size={15} aria-hidden />
                </Link>}
                {sent && <QuoteUpdatedReply sent={sent} record={record} hit={pair.hit} onClose={onClose}/>}
                {draft && <ReplaceCorrectedQuote draft={draft} record={record} external={pair.hit} onReplaced={key => {
                  onClose();
                  draft.onReplaced(key);
                }}/>}
              </div>
            </li>;
          })}
        </ol>}
      </div>
    </dialog>
    {current && comparing && <ComparisonDialog original={current.original} revised={current.revised} threadId={threadId} external={!!external || !!sent?.leave}
      title={zh ? "对比回答" : "Compare replies"} trigger={comparing.button} onCopy={onCopy}
      onBackToCorrections={() => setComparing(null)} onClose={onClose}/>}
  </>;
}
