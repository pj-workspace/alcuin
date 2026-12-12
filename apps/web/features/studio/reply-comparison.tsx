"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, ChevronUp, Columns2, Highlighter, X } from "lucide-react";
import Link from "next/link";
import { useContext, useId, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "@/shared/lib/i18n";
import { useAttachmentDialog } from "./attachments/use-attachment-dialog";
import motion from "./attachments/attachment-dialog-motion.module.css";
import { CitationResponse } from "./citations";
import { CitationFollowupContext } from "./citations/citation-followup";
import { CitationThreadContext } from "./citations/citation-document";
import { CitationNavigationContext } from "./citations/citation-navigation";
import { ReplyQuoteAction } from "./reply-quote-action";
import { ReplyQuoteContext } from "./reply-quote-context";
import { ComparisonFollowup } from "./comparison-followup";
import { useComparisonSwipe } from "./use-comparison-swipe";
import { useReplyDifferences } from "./use-reply-differences";
import { replyPairLabels } from "./questions/answer-history-context";
import { effortNames } from "./run-profile-model";
import type { ConversationTurn } from "./thread-session-reducer";
import { useReplyModelReceipt } from "./use-reply-model-receipt";
import styles from "./reply-comparison.module.css";

type Comparison = {
  original: ConversationTurn;
  revised: ConversationTurn;
  threadId: string;
  onCopy: (text: string) => void | Promise<void>;
};

export function CompareReplies(props: Comparison) {
  const zh = useI18n().locale === "zh";
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const title = zh ? "对比回答" : "Compare replies";
  return <>
    <button type="button" aria-haspopup="dialog" onClick={event => setTrigger(event.currentTarget)}>
      <Columns2 size={15} aria-hidden />{title}
    </button>
    {trigger && createPortal(<ComparisonDialog {...props} trigger={trigger} title={title}
      onClose={() => setTrigger(null)} />, document.body)}
  </>;
}

export function ComparisonDialog({ original, revised, trigger, title, threadId, onClose, onCopy, clarification, onBackToCorrections, external = false }: Comparison & {
  trigger: HTMLButtonElement; title: string; onClose(): void;
  external?: boolean;
  onBackToCorrections?: () => void;
  clarification?: { question: string; answers: [string, string]; onBack(): void };
}) {
  const zh = useI18n().locale === "zh";
  const id = useId();
  const { dialog, closing, close, closeThen } = useAttachmentDialog(trigger, onBackToCorrections ?? onClose);
  const [selected, setSelected] = useState(1);
  const tabs = useRef<HTMLDivElement>(null);
  const pair = useRef<HTMLDivElement>(null);
  useComparisonSwipe(pair, selected, setSelected);
  const differences = useReplyDifferences(pair, original.assistantText, revised.assistantText);
  const { active, changes, index } = differences;
  const count = changes.length;
  const changeLabel = zh ? `${count} 处变化` : count === 1 ? "1 change" : `${count} changes`;
  function locate(position: number) {
    const change = changes[position];
    if (!change) return;
    if (!change.before.text) setSelected(1);
    if (!change.after.text) setSelected(0);
    differences.setIndex(position);
  }
  const activeQuote = useContext(ReplyQuoteContext);
  const activeCitation = useContext(CitationFollowupContext);
  const citationThread = useContext(CitationThreadContext);
  // Outside the source chat the only edit is replacing the draft row
  // under review. Do not attach private answers to a different chat.
  const quote = external ? null : activeQuote;
  const citation = external ? null : activeCitation;
  const labels = replyPairLabels(!!clarification, zh);
  const goBack = onBackToCorrections ?? clarification?.onBack;
  const back = onBackToCorrections ? (zh ? "返回更正记录" : "Back to correction history")
    : zh ? "返回回答记录" : "Back to answer history";
  const highlight = zh ? "标出回复差异" : "Highlight differences";
  const identical = original.assistantText === revised.assistantText;

  // The underlying editor is inert while this dialog is in the top layer.
  function returnToDraft(focus: () => void) {
    flushSync(onClose);
    focus();
  }

  return <dialog ref={dialog} aria-labelledby={id} data-closing={closing || undefined}
    className={styles.dialog + " " + motion.dialog}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (clarification) closeThen(clarification.onBack);
      else close();
    }}
    onClick={event => {
      if (event.target === event.currentTarget) close();
      const link = event.target instanceof Element && event.target.closest("a[href]");
      if (link && link.getAttribute("href")?.startsWith("/studio?") && !event.metaKey && !event.ctrlKey) onClose();
    }}>
    <div className={styles.layout}>
      <header className={styles.heading}>
        {goBack ? <button type="button" className={styles.back} aria-label={back} title={back}
          onClick={() => closeThen(goBack)}><ArrowLeft size={18} aria-hidden /></button>
          : <Columns2 size={19} aria-hidden />}
        <h2 id={id}>{title}</h2>
        {identical && <span>{zh ? "两次回答的正文相同" : "Both replies have the same text"}</span>}
        {count > 0 && <div className={styles.tools}>
          {differences.enabled && <button type="button" className={styles.count} aria-expanded={!!active}
            onClick={() => active ? differences.setIndex(-1) : locate(0)}>
            {changeLabel}<ChevronDown size={14} aria-hidden />
          </button>}
          <button type="button" className={styles.highlight}
            aria-label={highlight} title={highlight} aria-pressed={differences.enabled} onClick={differences.toggle}>
            <Highlighter size={16} aria-hidden />
          </button>
        </div>}
        <button type="button" onClick={close} aria-label={zh ? "关闭对比" : "Close comparison"}><X size={19} aria-hidden /></button>
      </header>
      {clarification && <p className={styles.prompt} dir="auto">{clarification.question}</p>}
      {active && <div className={styles.navigation} role="group" aria-label={zh ? "逐处查看" : "Review changes"}>
        <div className={styles.delta} key={index}>
          {(!active.before.text || !active.after.text) &&
            <span>{active.before.text ? (zh ? "删去" : "Removed") : (zh ? "新增" : "Added")}</span>}
          {[active.before, active.after].map(({ text }, side) => text && <button type="button" key={side}
            title={text} aria-label={labels[side] + " · " + text}
            onClick={() => { setSelected(side); differences.revisit(side); }}>
            {side ? <ins dir="auto">{text}</ins> : <del dir="auto">{text}</del>}
          </button>)}
          {active.before.text && active.after.text && <ArrowRight size={15} aria-hidden />}
        </div>
        <span className={styles.position} aria-live="polite" aria-atomic="true">
          {index + 1} / {count}
          <span className="visually-hidden">{active.before.text && labels[0] + " " + active.before.text}
            {" "}{active.after.text && labels[1] + " " + active.after.text}</span>
        </span>
        {count > 1 && <>
          <button type="button" aria-label={zh ? "上一处变化" : "Previous change"} onClick={() => locate((index + count - 1) % count)}>
            <ChevronUp size={17} aria-hidden />
          </button>
          <button type="button" aria-label={zh ? "下一处变化" : "Next change"} onClick={() => locate((index + 1) % count)}>
            <ChevronDown size={17} aria-hidden />
          </button>
        </>}
      </div>}
      <div className={styles.tabs} ref={tabs} role="tablist" aria-label={title} data-selected={selected}>
        {labels.map((label, index) => <button key={index} type="button" role="tab"
          aria-selected={selected === index} aria-controls={id + "-pane-" + index}
          tabIndex={selected === index ? 0 : -1} onClick={() => setSelected(index)}
          onKeyDown={event => {
            if (!["Home", "End", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? 0 : event.key === "End" ? 1 : 1 - index;
            setSelected(next);
            tabs.current?.querySelectorAll("button")[next]?.focus();
          }}>{label}</button>)}
      </div>
      <div className={styles.pair} ref={pair}>
        <CitationNavigationContext.Provider value={null}>
          <CitationThreadContext.Provider value={external ? null : citationThread}>
            <CitationFollowupContext.Provider value={citation ? { ...citation, focusComposer: () => returnToDraft(citation.focusComposer) } : null}>
              <ReplyQuoteContext.Provider value={quote ? { ...quote, focusComposer: () => returnToDraft(quote.focusComposer) } : null}>
                {[original, revised].map((turn, index) => turn.runId && <ReplyPane key={turn.runId}
                  turn={turn} external={external} runId={turn.runId} threadId={threadId} label={labels[index]} selected={selected === index}
                  showPromptLabel={!!turn.input && Boolean(original.replyCorrectionRunId || revised.replyCorrectionRunId)}
                  clarification={clarification?.answers[index]} id={id + "-pane-" + index} onCopy={onCopy} />)}
              </ReplyQuoteContext.Provider>
            </CitationFollowupContext.Provider>
          </CitationThreadContext.Provider>
        </CitationNavigationContext.Provider>
      </div>
      {quote?.threadId === threadId && original.runId && revised.runId &&
        <ComparisonFollowup key={original.runId + "/" + revised.runId + "/" + (active ? index : -1)} closing={closing}
          change={active}
          fromAnswers={!!clarification}
          original={{ runId: original.runId, text: original.assistantText }}
          revised={{ runId: revised.runId, text: revised.assistantText }}
          onAdded={() => returnToDraft(quote.focusComposer)} />}
    </div>
  </dialog>;
}

function ReplyPane({ turn, threadId, runId, label, selected, id, onCopy, clarification, showPromptLabel, external }: {
  turn: ConversationTurn; threadId: string; runId: string; label: string;
  external: boolean;
  showPromptLabel: boolean;
  clarification?: string;
  selected: boolean; id: string; onCopy: Comparison["onCopy"];
}) {
  const zh = useI18n().locale === "zh";
  const { catalog, receipt, failed, retry } = useReplyModelReceipt(threadId, runId, turn.events, !external);
  const model = receipt?.kind === "provider" && catalog?.models.find(item =>
    item.model === receipt.model && item.provider === receipt.provider);
  let modelLabel = zh ? "模型未记录" : "Model not recorded";
  if (model) modelLabel = model.label;
  else if (receipt?.kind === "provider" && receipt.model) modelLabel = receipt.model;
  else if (receipt?.kind === "preview") modelLabel = zh ? "本地预览" : "Local preview";
  else if (receipt?.kind === "tool") modelLabel = zh ? "工具输出" : "Tool output";
  else if (receipt?.kind === "approval") modelLabel = zh ? "操作回执" : "Action receipt";
  const effort = receipt?.kind === "provider" && receipt.reasoningEffort
    ? effortNames[receipt.reasoningEffort][zh ? 1 : 0] : null;
  const jump = zh ? "在对话中查看" : "Show in chat";

  return <section id={id} aria-label={label} className={styles.pane} data-selected={selected}>
    <header className={styles.paneHeading}>
      <h3>{label}</h3>
      {receipt && <span title={modelLabel}>{modelLabel}</span>}
      {effort && <span className={styles.effort}>{zh ? "推理" : "Reasoning"} · {effort}</span>}
      {failed && <button type="button" onClick={retry}>{zh ? "重试读取模型" : "Retry loading model"}</button>}
      {!external && <Link href={{ pathname: "/studio", query: { thread: threadId, run: runId, speaker: "assistant" } }}
        scroll={false} aria-label={jump} title={jump}><ArrowUpRight size={16} aria-hidden /></Link>}
    </header>
    <div className={styles.reading} data-comparison-reading="" tabIndex={0} aria-label={label}>
      {clarification && <span className={styles.speaker}>{zh ? "你的回答" : "Your answer"}</span>}
      {!clarification && showPromptLabel && <span className={styles.speaker}>
        {turn.replyCorrectionRunId ? (zh ? "你的更正" : "Your correction") : (zh ? "你的提问" : "Your question")}
      </span>}
      {(clarification || turn.input) && <p className={styles.question} dir="auto">{clarification ?? turn.input}</p>}
      {clarification && <span className={styles.speaker}>{zh ? "AI 回复" : "AI reply"}</span>}
      <CitationResponse content={turn.assistantText} events={turn.events} runId={runId} withSourcePositions
        onCopy={onCopy} extraAction={<ReplyQuoteAction threadId={threadId} runId={runId} text={turn.assistantText} />} />
    </div>
  </section>;
}
