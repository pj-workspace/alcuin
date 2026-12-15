"use client";

import type { AnswerUpdateMessagePart } from "@alcuin/contracts";
import { ArrowUpRight, Check, Columns2, History, LoaderCircle, PencilLine, Quote, X } from "lucide-react";
import Link from "next/link";
import { useContext, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { compareRewrite } from "../artifacts/rewrite-diff";
import { useAttachmentDialog } from "../attachments/use-attachment-dialog";
import { loadRunCitations } from "../citations/citation-access";
import { CitationFollowupContext } from "../citations/citation-followup";
import { CorrectionSources } from "../approvals/correction-sources";
import { ComparisonDialog } from "../reply-comparison";
import { savedReplyKind } from "../thread-session-reducer";
import { loadedAnswerSource, matchesAnswerSnapshot, type AnswerEntry } from "./answer-history";
import styles from "./answer-history-dialog.module.css";

type Props = {
  trigger: HTMLButtonElement;
  label: string;
  entries: readonly AnswerEntry[];
  target: AnswerUpdateMessagePart;
  threadId: string;
  fromUpdate?: string;
  fromReply?: string;
  compareFrom?: string;
  onClose(): void;
  onReuse?(text: string): void;
};

async function verify(entry: AnswerEntry, threadId: string, target: AnswerUpdateMessagePart, signal: AbortSignal) {
  // Older turns may only have their message in the thread preview. Fetch just the chosen records.
  const source = entry.source ?? loadedAnswerSource(threadId, target, entry, await loadRunCitations(entry.runId));
  if (!source || signal.aborted) return;
  const snapshot = await alcuinApi.previewCitation(threadId, { run_id: source.runId, event_id: source.eventId }, signal);
  if (matchesAnswerSnapshot(snapshot, source)) return snapshot;
}

function useAnswerComparison(before: string, after: string) {
  return useMemo(() => {
    const excerpt = (text: string) => Array.from(text).slice(0, 1200).join("");
    return {
      diff: compareRewrite(before, after),
      beyondExcerpt: before !== after && excerpt(before) === excerpt(after),
    };
  }, [before, after]);
}

export function AnswerHistoryDialog(props: Props) {
  const { compareFrom, entries, threadId, trigger, target, onClose } = props;
  const zh = useI18n().locale === "zh";
  const turns = useContext(CorrectionSources);
  const [selected, setSelected] = useState<string[]>(() => compareFrom ? [compareFrom, entries.at(-1)!.runId] : []);
  const [view, setView] = useState<"history" | "replies" | "back">("history");
  const chosen = entries.filter(entry => selected.includes(entry.runId));
  // Match only the runs that recorded the two answers, never a follow-up that mentioned one.
  const [earlier, later] = chosen.length === 2 ? chosen.map(entry => turns.find(turn =>
    turn.runId === entry.runId && !turn.taskStep && savedReplyKind(turn) === "complete")) : [];
  const compareTitle = zh ? "对比 AI 回复" : "Compare AI replies";
  if (view === "replies" && earlier && later) {
    return <ComparisonDialog original={earlier} revised={later} trigger={trigger} title={compareTitle}
      threadId={threadId} onCopy={text => navigator.clipboard.writeText(text)} onClose={onClose}
      clarification={{ question: target.question, answers: [chosen[0].text, chosen[1].text], onBack: () => setView("back") }} />;
  }
  return <HistorySheet {...props} selected={selected} chosen={chosen} compareTitle={compareTitle}
    onSelect={setSelected} returning={view === "back"} onCompare={earlier && later ? () => setView("replies") : undefined} />;
}

function HistorySheet({ trigger, label, entries, target, threadId, fromUpdate, fromReply, compareFrom, onClose, onReuse,
  selected, chosen, compareTitle, onSelect, returning, onCompare }: Props & {
    selected: string[]; chosen: AnswerEntry[]; compareTitle: string;
    onSelect(items: string[]): void; returning: boolean; onCompare?: () => void;
  }) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const { dialog, close, closing, closeThen } = useAttachmentDialog(trigger, onClose);
  const composer = useContext(CitationFollowupContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const opened = useRef<HTMLLIElement>(null);
  const compareButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    opened.current?.scrollIntoView({ block: "nearest" });
    if (returning) compareButton.current?.focus({ preventScroll: true });
    return () => request.current?.abort();
  }, [returning]);

  const latest = entries[entries.length - 1];
  const [earlier, later] = chosen;
  const compare = chosen.length === 2;
  const { diff, beyondExcerpt } = useAnswerComparison(compare ? earlier.text : "", compare ? later.text : "");
  const reuse = onReuse && chosen.length === 1 && earlier.text !== latest.text;
  const inDraft = (entry: AnswerEntry) => composer?.hasAnswer(entry.runId, target.input_id);
  const fresh = chosen.filter(entry => !inDraft(entry));
  const room = composer?.availableSlots ?? 0;
  const blocked = !composer || composer.threadId !== threadId || !fresh.length || fresh.length > room;
  const time = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en",
    { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }), [zh]);

  function dismiss() {
    request.current?.abort();
    close();
  }

  async function quote() {
    if (!composer || blocked || request.current || closing) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    try {
      const snapshots = await Promise.all(fresh.map(entry => verify(entry, threadId, target, controller.signal)));
      if (controller.signal.aborted) return;
      if (snapshots.every(snapshot => snapshot !== undefined)) {
        if (composer.stageAnswers(snapshots)) {
          closeThen(() => {
            flushSync(onClose);
            composer.focusComposer();
          });
          return;
        }
        setError(zh ? "草稿的来源已变化，请重新选择。" : "Your draft sources changed. Review your selection.");
        return;
      }
      setError(zh ? "有回答无法核对，草稿未变。请重试或减少选择。" : "An answer could not be verified. Your draft is unchanged. Retry or select fewer answers.");
    } catch {
      if (!controller.signal.aborted) setError(zh ? "核对失败，草稿未变。请重试。" : "Couldn’t check the answers. Your draft is unchanged. Try again.");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      controller.abort();
      request.current = null;
    }
  }

  function hint() {
    if (!composer) return zh ? "可以先对比回答，等输入框可用后再引用。" : "Compare now and quote when the composer is available.";
    if (!chosen.length) return zh ? "选择两条可对比变化" : "Select two answers to compare";
    if (!fresh.length) return zh ? "已在草稿中" : "Already in your draft";
    if (fresh.length > room) return room
      ? (zh ? `草稿还可加入 ${room} 条来源` : `Room for ${room} more ${room === 1 ? "source" : "sources"}`)
      : (zh ? "请先检查或移除草稿中的来源" : "Check or remove a draft source first");
    if (compare && earlier.text === later.text) return zh ? "两次回答相同" : "The answers are identical";
    if (beyondExcerpt) {
      return zh ? "差异在引用范围之外，两段引文相同。" : "The answers differ beyond the quoted text. Both excerpts are identical.";
    }
    if (diff) return zh ? "已标出两次回答的差异" : "Differences highlighted";
    return zh ? `已选 ${chosen.length} 条` : `${chosen.length} selected`;
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby={id} aria-describedby={id + "-question"}
    data-closing={closing} onCancel={e => { e.preventDefault(); dismiss(); }}
    onClick={e => { if (e.target === e.currentTarget) dismiss(); }}>
    <div className={styles.sheet}>
      <header>
        <div className={styles.heading}><History size={18} aria-hidden/><h2 id={id}>{label}</h2>
          <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={dismiss}><X size={18} aria-hidden/></button>
        </div>
        <p id={id + "-question"} dir="auto">{target.question}</p>
      </header>
      <ol aria-label={zh ? "历次回答" : "Recorded answers"}>
        {entries.map((entry, index) => {
          const original = index === 0;
          const current = entry === latest;
          const active = (returning ? earlier?.runId : compareFrom ?? fromUpdate) === entry.runId;
          const checked = selected.includes(entry.runId);
          const name = original ? (zh ? "原回答" : "Original answer") : current ? (zh ? "最新回答" : "Latest answer")
            : (zh ? `第 ${index} 次更正` : `Update ${index}`);
          const runs = entry === earlier ? diff?.original : entry === later ? diff?.suggested : null;
          const truncated = Array.from(entry.text).length > 1200;
          const preview = id + "-answer-" + index;
          const link = original ? (zh ? "查看原提问" : "View original question") : (zh ? "查看更正" : "View update");
          return <li key={entry.runId} ref={active ? opened : undefined} data-checked={checked} data-latest={current}>
            <label>
              <span className={styles.box}>
                <input type="checkbox" checked={checked} aria-describedby={preview}
                  aria-label={zh ? "选择" + name : "Select " + name.toLowerCase()}
                  disabled={busy || closing || (!checked && selected.length >= 4)}
                  onChange={() => {
                    setError("");
                    onSelect(checked ? selected.filter(run => run !== entry.runId) : [...selected, entry.runId]);
                  }} />
                <Check size={13} strokeWidth={3} aria-hidden />
              </span>
              <span className={styles.entry}>
                <span className={styles.meta}>
                  <strong>{name}</strong>
                  {entry.at && Number.isFinite(Date.parse(entry.at)) && <time dateTime={entry.at}>{time.format(new Date(entry.at))}</time>}
                </span>
                <span className={styles.words} id={preview} dir="auto">{runs ? runs.map((run, i) =>
                  !run.changed ? run.text : entry === earlier ? <del key={i}>{run.text}</del> : <ins key={i}>{run.text}</ins>
                ) : entry.text}</span>
                {truncated && <small>{zh ? "仅引用前 1200 字" : "Quotes include the first 1,200 characters"}</small>}
                {inDraft(entry) && <small>{zh ? "已在草稿中" : "Already in draft"}</small>}
              </span>
            </label>
            <Link title={link} aria-label={link + " · " + name} scroll={false} onClick={dismiss}
              href={{ pathname: "/studio", query: { thread: threadId, run: entry.runId,
                ...(original ? { question: target.input_id } : { speaker: "user" }),
                ...(!fromReply && entry.runId === (fromUpdate ?? target.run_id) ? {} : {
                  fromThread: threadId, fromRun: fromReply ?? fromUpdate ?? target.run_id, fromSpeaker: fromUpdate ? "user" : "assistant",
                }) } }}>
              <ArrowUpRight size={16} aria-hidden />
            </Link>
          </li>;
        })}
      </ol>
      <footer>
        {error ? <p role="alert">{error}</p> : <p role="status">{hint()}</p>}
        <div className={styles.actions}>
          {onCompare && <button type="button" className={styles.compare} ref={compareButton} disabled={busy || closing}
            aria-haspopup="dialog" onClick={() => closeThen(onCompare)}>
            <Columns2 size={15} aria-hidden/>{compareTitle}
          </button>}
          {reuse && <button type="button" className={styles.reuse} disabled={busy || closing} aria-haspopup="dialog"
            onClick={() => closeThen(() => onReuse(earlier.text))}>
            <PencilLine size={14} aria-hidden/>{zh ? "用这条更正" : "Reuse as update"}
          </button>}
          <button type="button" className={styles.quote} aria-busy={busy} disabled={blocked || busy || closing} onClick={quote}>
            {busy ? <LoaderCircle size={16} aria-hidden/> : <Quote size={15} aria-hidden/>}
            {busy ? (zh ? "正在核对…" : "Checking…") : (zh ? "引用所选回答" : "Quote selected answers")}
          </button>
        </div>
      </footer>
    </div>
  </dialog>;
}
