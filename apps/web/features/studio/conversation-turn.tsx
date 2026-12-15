"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { CornerLeftUp, FileText, Globe, PanelRightOpen, PencilLine } from "lucide-react";
import Link from "next/link";
import type { ConversationDocument } from "./artifacts/artifact-workspace-model";
import styles from "./conversation-document.module.css";
import turnStyles from "./conversation-turn.module.css";
import { memo, useMemo } from "react";

import { MessageAttachments } from "@/features/studio/attachments";
import { RunOutput } from "@/features/studio/run-output";
import { CorrectionHistory } from "./correction-history";
import { SentCitationContext } from "./citations/citation-response";
import { sentCitationQuote } from "./reply-correction-history";
import { CompareReplies } from "./reply-comparison";
import { savedReplyKind, type ConversationTurn as ConversationTurnModel } from "@/features/studio/thread-session-reducer";
import type { OpenReviewDocument } from "./artifacts/rewrite-review";
import { useI18n } from "@/shared/lib/i18n";
import { approvalDraftKey } from "@/features/studio/approvals/approval-draft";
import { CorrectionContext } from "./approvals/correction-context";
import { ApprovalCard } from "@/features/studio/approvals/approval-card";
import { approvalRecords, type ApprovalDecision } from "@/features/studio/approvals/approval-model";
import { QuestionCard } from "@/features/studio/questions/question-card";
import { AnswerHistoryButton } from "./questions/answer-update";
import { questionRecords } from "@/features/studio/questions/question-model";
import { MessageArtifactReferences } from "@/features/studio/artifacts/artifact-reference";
import { RewriteReview } from "@/features/studio/artifacts/rewrite-review";

import { MessageExcerpt, usePairedPreviews } from "./message-excerpts";
import { messagePointerKey } from "./composer-draft-store";
import { SavedCitationReferences } from "./citations/citation-followup";
import { receiptSource } from "./citations/citation-model";
import { PassageReferenceButton } from "./attachments/passage-followup";

export const ConversationTurn = memo(function ConversationTurn({
  turn,
  originalReply,
  pairedRevision,
  documents,
  workspaceId,
  threadId,
  active,
  atOrigin,
  running,
  busy,
  speechAvailable,
  userRef,
  agentRef,
  onCopy,
  onReviseQuestion,
  onRewriteApplied,
  onOpenDocument,
  onDecision,
  onAnswer,
  canvasQuestions,
  canvasApprovals,
}: {
  turn: ConversationTurnModel;
  originalReply?: ConversationTurnModel;
  pairedRevision?: string;
  documents?: ConversationDocument[];
  workspaceId: string;
  threadId: string | null;
  active: boolean;
  atOrigin: boolean;
  running: boolean;
  busy: boolean;
  speechAvailable: boolean;
  userRef?: React.Ref<HTMLElement>;
  agentRef?: React.Ref<HTMLElement>;
  onCopy: (text: string) => void | Promise<void>;
  onReviseQuestion?: (runId: string, text: string) => void;
  onRewriteApplied: () => void;
  onOpenDocument: OpenReviewDocument;
  onDecision: (runId: string, approvalId: string, decision: ApprovalDecision, note?: string, correction?: string) => Promise<void>;
  canvasApprovals?: readonly string[];
  canvasQuestions?: readonly string[];
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean, reply?: MessageReferencePart) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const renderCorrection = useMemo<React.ContextType<typeof SentCitationContext>>(() => {
    if (!threadId || pairedRevision || !turn.hasSavedMessageReferences || turn.replyCorrectionRunId ||
      turn.status !== "completed" || turn.optimistic) return null;
    return function renderSentCorrection(source, leave) {
      const part = sentCitationQuote(turn, source);
      return part && <CorrectionHistory key={messagePointerKey(part)} sent={{ part, destination: threadId, leave }}/>;
    };
  }, [threadId, pairedRevision, turn]);
  const previews = usePairedPreviews(pairedRevision, turn.messageReferences?.[0], turn.messageReferences?.[1]);
  const context = turn.events.find(e => e.run_id === turn.runId && e.type === "context.assembled");
  const approvals = approvalRecords(turn.events, turn.status).filter(record => !canvasApprovals?.includes(record.id));
  const rewrite = turn.artifactReferences?.find(reference => reference.selection);
  const queryIsMessage = Boolean(turn.webQuery && turn.input.trim().replace(/\s+/g, " ") === turn.webQuery.trim().replace(/\s+/g, " "));
  const queryLabel = locale === "zh" ? "公开网页搜索词" : "Public web query";
  const lookup = turn.webQuery ? turn.events.findLast(event => event.type === "tool.completed"
    && event.payload.tool === "web.search" && event.payload.source === "user_web_query")?.payload : undefined;
  const zh = locale === "zh";
  let outcome = "";
  if (lookup?.outcome === "results" && Number.isInteger(lookup.result_count)) {
    const count = lookup.result_count;
    outcome = zh ? `返回 ${count} 条结果` : `${count} ${count === 1 ? "result" : "results"}`;
    if (lookup.degraded) outcome += zh ? "（缓存）" : " (cached)";
  } else if (lookup?.outcome === "empty") outcome = zh ? "未找到结果" : "No results";
  else if (lookup?.outcome === "unavailable") outcome = zh ? "搜索服务暂时不可用" : "Search unavailable";
  else if (lookup?.outcome === "cancelled") outcome = zh ? "已停止搜索" : "Search stopped";
  const hasUserContent = Boolean(turn.webQuery || turn.input.trim() || turn.messageReferences?.length || turn.passageReference || turn.attachments.length > 0 || turn.artifactReferences?.length || turn.citationReferences?.length);

  return (
    <section className={`conversation-turn ${turnStyles.turn}`} data-run-id={turn.runId} data-source-current={atOrigin || undefined}
      tabIndex={atOrigin ? -1 : undefined} aria-label={atOrigin ? (locale === "zh" ? "首次检索时的对话" : "Original conversation turn") : undefined} data-entering={turn.optimistic || undefined} data-active={active || undefined}>
      {atOrigin && <div className="citation-origin-caption">{locale === "zh" ? "首次检索时的提问" : "Question that led to this source"}</div>}
      {hasUserContent && (
        <article className="user-turn" tabIndex={-1} ref={userRef} aria-label={t("You said")}>
          <div className="user-message" role={queryIsMessage ? "group" : undefined} aria-label={queryIsMessage ? queryLabel : undefined}>
            {turn.answerUpdate && threadId && turn.runId && turn.confirmedInput && <div className={turnStyles.update}>
              <AnswerHistoryButton target={turn.answerUpdate} threadId={threadId} fromUpdate={turn.runId} />
              <Link className={turnStyles.followup} scroll={false}
                href={{ pathname: "/studio", query: { thread: threadId, run: turn.answerUpdate.run_id, question: turn.answerUpdate.input_id,
                  fromThread: threadId, fromRun: turn.runId, fromSpeaker: "user" } }}>
                <CornerLeftUp size={13} aria-hidden/>{zh ? "查看原提问" : "View original question"}
              </Link>
              <bdi>{turn.answerUpdate.question}</bdi>
            </div>}
            {turn.questionRevision && threadId && turn.runId && <Link className={turnStyles.followup}
              title={turn.questionRevision.excerpt}
              href={{ pathname: "/studio", query: { thread: threadId, run: turn.questionRevision.runId, speaker: "user",
                fromThread: threadId, fromRun: turn.runId, fromSpeaker: "user" } }} scroll={false}>
              <CornerLeftUp size={13} aria-hidden/>{zh ? "查看原提问" : "View original question"}
            </Link>}
            {turn.followupToRunId && turn.runId && threadId && <>
              {turn.followupDelivery === "after_reply" && <span className={turnStyles.delivery}>
                {zh ? "已在回复结束后发送" : "Sent after reply"}
              </span>}
              <Link
                className={turnStyles.followup} data-followup-to-run={turn.followupToRunId}
                href={{ pathname: "/studio", query: { thread: threadId, run: turn.followupToRunId, speaker: "assistant",
                  fromThread: threadId, fromRun: turn.runId, fromSpeaker: "user" } }} scroll={false}>
                <CornerLeftUp size={13} aria-hidden="true" />{locale === "zh" ? "查看上一条回复" : "View previous reply"}
              </Link>
            </>}
            {turn.messageReferences?.map((part, index) => <MessageExcerpt key={messagePointerKey(part)} part={part} pairedRevision={pairedRevision}
              correction={turn.replyCorrectionRunId === part.run_id ? originalReply : undefined}
              pairedPreview={previews?.[index]}
              canRequote={turn.hasSavedMessageReferences && !turn.optimistic && turn.status === "completed"}
              returnTo={threadId && turn.runId ? { threadId, runId: turn.runId, speaker: "user" } : undefined} />)}
            {!!turn.citationReferences?.length && <SavedCitationReferences references={turn.citationReferences} threadId={threadId} runId={turn.runId} />}
            {Boolean(turn.artifactReferences?.length) && <MessageArtifactReferences references={turn.artifactReferences ?? []} />}
            {turn.passageReference && <PassageReferenceButton allowFollowup reference={turn.passageReference} />}
            <MessageAttachments attachments={turn.attachments} />
            {turn.webQuery && <div className={turnStyles.webSource} role={queryIsMessage ? undefined : "group"} aria-label={queryIsMessage ? undefined : queryLabel}>
              <div className={turnStyles.webSourceLabel}><Globe size={14} aria-hidden/>
                <span>{queryLabel}</span>{outcome && <span className={turnStyles.webOutcome}>{outcome}</span>}
              </div>
              {!queryIsMessage && <span className={turnStyles.webTerms}>{turn.webQuery}</span>}
            </div>}
            {turn.input && <p>{turn.input}</p>}
          </div>
          {turn.runId && turn.canReviseQuestion && turn.input.trim() && ["completed", "cancelled"].includes(turn.status) &&
            <button type="button" className={turnStyles.revise} disabled={!onReviseQuestion}
              onClick={() => onReviseQuestion?.(turn.runId!, turn.input)}>
              <PencilLine size={14} aria-hidden/>{zh ? "改问" : "Revise question"}
            </button>}
        </article>
      )}
      <article className="agent-turn" tabIndex={-1} ref={agentRef} aria-label={t("Agent response")}>
        <div className="agent-turn-content">
          {threadId && context && (context.payload.approval_corrections || context.payload.answer_updates) &&
            <CorrectionContext key={context.id} event={context} threadId={threadId} />}
          <SentCitationContext.Provider value={renderCorrection}>
            <RunOutput
              events={turn.events}
              status={turn.status}
              runId={turn.runId}
              canBranch={turn.canBranch}
              comparison={originalReply && threadId && turn.runId && turn.status === "completed" && !turn.optimistic &&
                turn.assistantText.trim() && <CompareReplies key={threadId} threadId={threadId}
                  original={originalReply} revised={turn} onCopy={onCopy} />}
              saveKind={savedReplyKind(turn)}
              quoteThreadId={turn.optimistic ? undefined : threadId}
              pairedRevision={pairedRevision}
              running={running}
              assistantText={turn.assistantText}
              passageReference={turn.status === "completed" ? turn.passageReference : undefined}
              attachments={turn.status === "completed" ? turn.attachments : undefined}
              documentReference={turn.status === "completed" ? turn.artifactReferences?.[0] : undefined}
              onReviseFailure={turn.runId && turn.canReviseQuestion && turn.input.trim() && onReviseQuestion
                ? () => onReviseQuestion(turn.runId!, turn.input) : undefined}
              speechAvailable={speechAvailable}
              documentLinks={documents?.map(document => <button key={document.id} type="button" className={styles.result}
                onClick={() => onOpenDocument(document.id)} aria-controls="canvas-panel-artifact">
                <FileText size={16} aria-hidden/><strong title={document.title}>{document.title}</strong>
                <span>{locale === "zh" ? "在画布中打开" : "Open in Canvas"}</span><PanelRightOpen size={15} aria-hidden/>
              </button>)}
              onCopy={onCopy}
              interaction={turn.runId && questionRecords(turn.events, turn.status).filter(record => !canvasQuestions?.includes(record.id)).map((record) => <QuestionCard key={record.id} record={record} runStatus={turn.status}
                source={receiptSource(record, turn.events, threadId, turn.runId)}
                draftScope={threadId && turn.runId ? { workspaceId, threadId, runId: turn.runId } : null} onAnswer={(answer, skip, reply) => onAnswer(turn.runId!, record.id, answer, skip, reply)} />)}
            />
          </SentCitationContext.Provider>
          {rewrite && threadId && turn.runId && turn.status === "completed" && turn.assistantText.trim() &&
            <RewriteReview key={turn.runId} runId={turn.runId} workspaceId={workspaceId} threadId={threadId}
              reference={rewrite} replacement={turn.assistantText} onApplied={onRewriteApplied} onOpenDocument={onOpenDocument} />}
          {turn.runId && approvals.map((record) => {
            const draftKey = approvalDraftKey(workspaceId, threadId, turn.runId!, record.id);
            return <ApprovalCard key={draftKey ?? JSON.stringify([workspaceId, turn.runId, record.id])} draftKey={draftKey} record={record} busy={busy}
              origin={!record.source && turn.confirmedInput ? { message: turn.confirmedInput } : undefined}
              onDecision={(decision, note, correction) => onDecision(turn.runId!, record.id, decision, note, correction)} />;
          })}
        </div>
      </article>
    </section>
  );
});
