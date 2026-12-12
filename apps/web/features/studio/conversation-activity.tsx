"use client";

import { ArrowUpLeft, BookOpen, Check, ChevronRight, CircleAlert, FileText, ListChecks, MessageSquare, RotateCcw, ShieldCheck, Wrench } from "lucide-react";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnswerHistoryContext } from "./questions/answer-history-context";
import { answerTitle } from "./questions/answer-history";
import { useI18n } from "@/shared/lib/i18n";
import type { ConversationTurn } from "./thread-session-reducer";
import { TurnPicker } from "./activity/turn-picker";
import { activityHighlights, activityRows, type ActivityRow } from "./activity/activity-model";
import { useActivityTurn } from "./activity/use-activity-turn";
import { ApprovalReview } from "./approvals/approval-review";
import { CorrectionContext } from "./approvals/correction-context";
import { CorrectionSources } from "./approvals/correction-sources";
import { ActionValue } from "./approvals/approval-changes";
import { actionFields, approvalPreviewTitle } from "./approvals/approval-model";
import { ProposalState } from "./approvals/proposal-navigation";
import { AnswerQuoteEvidence } from "./citations/answer-quote-evidence";
import { SourceActions } from "./citations/citation-response";
import { citationPageLabel, receiptSource, scopeAnswerEvidence, type CitationSource } from "./citations/citation-model";
import { AddCitationReference } from "./citations/citation-followup";
import { activeRunDuration } from "./run-duration";
import styles from "./conversation-activity.module.css";

const labels: Record<string, [string, string]> = {
  "run.started": ["开始处理提问", "Started working on your request"],
  "context.compaction.started": ["开始整理较早的对话", "Started summarizing earlier messages"],
  "context.compaction.completed": ["已整理较早的对话", "Summarized earlier messages"],
  "context.compaction.failed": ["未能整理较早的对话", "Couldn’t summarize earlier messages"],
  "context.assembled": ["已准备对话上下文", "Prepared the conversation context"],
  "reasoning.delta": ["开始思考", "Started thinking"],
  "message.delta": ["开始撰写回复", "Started writing the reply"],
  "tool.requested": ["发起工具调用", "Requested a tool"],
  "tool.completed": ["收到工具结果", "Received a tool result"],
  "approval.required": ["请你确认操作", "Asked for your approval"],
  "approval.decided": ["已记录你的决定", "Recorded your decision"],
  "input.required": ["请你补充信息", "Asked a follow-up question"],
  "input.answered": ["已记录你的回应", "Recorded your response"],
  "artifact.updated": ["更新了画布内容", "Updated the canvas"],
  "citation.created": ["添加了一条引用", "Added a source"],
  "run.completed": ["完成这次回复", "Finished the reply"],
  "run.failed": ["这次回复未能完成", "Couldn’t finish the reply"],
  "run.cancel_requested": ["收到停止请求", "Received the stop request"],
  "run.cancelled": ["已停止回复", "Stopped the reply"],
};

function headline({ first, question, approval, citation }: ActivityRow, zh: boolean) {
  if (first.type === "approval.required" && approval) {
    return approval.labels?.[zh ? "zh" : "en"]?.title || approvalPreviewTitle(approval.title, approval.tool)
      || (zh ? "请求确认操作" : "Requested confirmation");
  }
  if (citation?.kind === "answer_quote") return zh ? "将你选的 AI 回复列为来源" : "Added the AI reply you quoted";
  if (citation?.kind === "human_answer") return zh ? "将你的回答列为来源" : "Added your answer as a source";
  if (first.type === "input.answered" && question) {
    if (question.state === "skipped") return zh ? "你跳过了提问" : "You skipped the question";
    if (question.state === "answered") return zh ? "你的回答" : "Your answer";
  }
  if (first.type === "approval.decided" && approval) {
    if (approval.correction) return zh ? "你要求调整" : "You requested a change";
    if (approval.decision === "denied") return zh ? "你拒绝了操作" : "You declined the action";
    if (approval.decision === "approved") return zh ? "你允许了这次操作" : "You allowed the action";
  }
  if (first.type === "tool.completed") {
    if (first.payload.status === "denied") return zh ? "未执行操作" : "Action declined";
    if (first.payload.status === "failed") return zh ? "工具执行失败" : "Tool failed";
  }
  return labels[first.type]?.[zh ? 0 : 1] ?? (zh ? "记录了一项活动" : "Recorded an activity");
}

function Step({ row, threadId, original, zh, all, receipt }: { row: ActivityRow; all: boolean; threadId: string; original?: string; zh: boolean; receipt?: CitationSource }) {
  const { first, last, approval, question } = row;
  const type = first.type;
  const source = row.citation && scopeAnswerEvidence(row.citation, threadId);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const history = useContext(AnswerHistoryContext);
  const answer = source?.answerReference ?? receipt?.answerReference;
  const title = answer && answerTitle(answer, history, zh);
  const pages = source && citationPageLabel(source, zh);
  const proposal = approval && type === "approval.required" ? approval : null;
  const locale = zh ? "zh" : "en";
  const fields = proposal && actionFields(proposal, locale);
  const field = fields?.find(item => item.change) ?? fields?.find(item => proposal?.labels?.[locale]?.fields?.[item.key]);
  const note = type === "input.required" ? question?.question : type === "input.answered" && question?.state === "answered" ? question.answer
    : type === "approval.decided" ? approval?.correction
    : type === "citation.created" && source?.kind !== "human_answer" ? source?.title : null;
  const detail = type.startsWith("tool.") ? first.payload.result_summary ?? first.payload.summary : undefined;
  const Icon = type.startsWith("tool.") ? Wrench : type.startsWith("input.") ? MessageSquare
    : type.startsWith("approval.") ? ShieldCheck : type === "citation.created" ? BookOpen
    : type === "artifact.updated" ? FileText : type === "run.completed" ? Check : type === "run.failed" ? CircleAlert : null;
  const date = new Date(first.timestamp);
  return <li data-event={type}>
    <span className={styles.node} aria-hidden>{Icon && <Icon size={13} />}</span>
    <details onToggle={source?.quoteReference ? event => setQuoteOpen(event.currentTarget.open) : undefined}>
      <summary>
        <span className={styles.title}>{title && source
          ? (zh ? `将${title}列为来源` : `Added ${title.toLowerCase()} as a source`)
          : title ?? headline(row, zh)}</span>
        {Number.isFinite(date.getTime()) && <time dateTime={first.timestamp}>
          {date.toLocaleTimeString(zh ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit" })}
        </time>}
        <ChevronRight size={14} aria-hidden />
      </summary>
      {typeof detail === "string" && detail.trim() && <p dir="auto">{detail}</p>}
      {source && <>
        {source.answerReference && <p dir="auto">{source.answerReference.question}</p>}
        {source.snippet && <p dir="auto">{source.snippet}</p>}
        {quoteOpen && source.quoteReference && <AnswerQuoteEvidence pointer={source.quoteReference} zh={zh} />}
        <SourceActions source={source} />
      </>}
      <code>{type} · #{first.sequence}{first !== last && `–${last.sequence}`}</code>
    </details>
    {note && <p className={styles.note} dir="auto">{note}{pages && <span> · {pages}</span>}</p>}
    {receipt && <AddCitationReference source={receipt} />}
    {field && <div className={styles.field}><span>{field.label}</span><ActionValue field={field} /></div>}
    {proposal && <div className={styles.action}>
      {!all && proposal.decision === "approved" && <span className={styles.allowed}>{zh ? "你已允许" : "You allowed this"}</span>}
      {(!all || !proposal.decision) && <ProposalState record={proposal} />}
      <ApprovalReview record={proposal} origin={!proposal.source && original ? { message: original } : undefined} />
    </div>}
  </li>;
}

type ActivityProps = {
  workspaceId: string;
  threadId: string;
  turns: ConversationTurn[];
  selectedRunId: string | null;
  waiting?: { runId: string; label: string };
  onSelect(runId: string): void;
  onShowInChat(runId: string, anchor: HTMLElement): void;
};

export function ConversationActivity({ turns, selectedRunId, onSelect, ...props }: ActivityProps) {
  const zh = useI18n().locale === "zh";
  const available = useMemo(() => turns.filter(turn => turn.runId), [turns]);
  const selected = available.findIndex(turn => turn.runId === selectedRunId);
  const index = selected < 0 ? available.length - 1 : selected;
  const current = available[index];
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0, behavior: "instant" });
  }, [current?.runId]);
  if (!current?.runId) return <p className={styles.empty}>{zh ? "还没有执行记录。" : "No activity yet."}</p>;
  return <div className={styles.root} ref={root} data-activity-run={current.runId}>
    <TurnPicker turns={available} index={index} onSelect={i => onSelect(available[i].runId!)} />
    <CorrectionSources.Provider value={available}>
      <ActivityBody key={current.runId} {...props} current={current} />
    </CorrectionSources.Provider>
  </div>;
}

function ActivityBody({ current, workspaceId, threadId, onShowInChat, waiting }: Pick<ActivityProps, "workspaceId" | "threadId" | "onShowInChat" | "waiting"> & {
  current: ConversationTurn;
}) {
  const zh = useI18n().locale === "zh";
  const { turn, loading, failed, retry } = useActivityTurn(current, workspaceId, threadId);
  const rows = useMemo(() => activityRows(turn), [turn]);
  const [all, setAll] = useState(false);
  const highlights = useMemo(() => activityHighlights(rows), [rows]);
  const showFilter = highlights.length < rows.length;
  const context = rows.find(row => row.first.type === "context.assembled" &&
    (row.first.payload.approval_corrections || row.first.payload.answer_updates))?.first;
  const duration = useMemo(() => !failed && !loading && ["completed", "failed", "cancelled"].includes(turn.status)
    ? activeRunDuration(turn.events) : 0, [failed, loading, turn]);
  return <div className={styles.body}>
    <div className={styles.tools}>
      <button type="button" onClick={event => onShowInChat(turn.runId!, event.currentTarget)}>
        <ArrowUpLeft size={15} aria-hidden />{waiting && waiting.runId === turn.runId ? waiting.label : zh ? "定位到回复" : "Show in chat"}
      </button>
      {showFilter && <button type="button" aria-pressed={all} onClick={() => setAll(!all)}>
        <ListChecks size={15} aria-hidden />{zh ? "全部步骤" : "All steps"}
      </button>}
    </div>
    {loading && <div className={styles.info} role="status"><span className="micro-loader" />{zh ? "正在读取执行记录…" : "Loading activity…"}</div>}
    {failed && <div className={styles.info} role="status">
      <span>{zh ? "未能读取完整记录" : "Some activity couldn’t be loaded"}</span>
      <button type="button" onClick={retry}><RotateCcw size={14} aria-hidden />{zh ? "重试" : "Retry"}</button>
    </div>}
    {!rows.length && !loading && !failed && <p className={styles.empty}>{zh ? "这轮对话还没有执行记录。" : "No activity for this turn yet."}</p>}
    {context && <CorrectionContext key={context.id} event={context} threadId={threadId} />}
    <ol className={styles.list} aria-label={zh ? "本轮执行过程" : "Activity for this turn"}>
      {(all ? rows : highlights).map(row => <Step key={row.first.id} row={row} all={all}
        receipt={row.first.type === "input.answered" && row.question
          ? receiptSource(row.question, turn.events, threadId, turn.runId) : undefined}
        zh={zh} threadId={threadId} original={turn.confirmedInput} />)}
    </ol>
    {duration > 0 ? <p className={styles.duration}>
      {zh ? "处理用时" : "Active time"} {duration < 0.1 ? "<0.1" : +duration.toFixed(1)}{zh ? " 秒" : "s"}
      {rows.some(row => row.question || row.approval) && (zh ? "，不含等待你的时间" : ", excluding time waiting for you")}
    </p> : null}
  </div>;
}
