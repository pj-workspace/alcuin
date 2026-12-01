"use client";

import { FileText, PanelRightOpen } from "lucide-react";
import type { ConversationDocument } from "./artifacts/artifact-workspace-model";
import styles from "./conversation-document.module.css";
import { memo } from "react";

import { MessageAttachments } from "@/features/studio/attachments";
import { RewriteReview } from "./artifacts/rewrite-review";
import { RunOutput } from "@/features/studio/run-output";
import type { OpenReviewDocument } from "./artifacts/rewrite-review";
import type { ConversationTurn as ConversationTurnModel } from "@/features/studio/thread-session-reducer";
import { useI18n } from "@/shared/lib/i18n";
import { ApprovalCard } from "@/features/studio/approvals/approval-card";
import { approvalRecords, type ApprovalDecision } from "@/features/studio/approvals/approval-model";
import { QuestionCard } from "@/features/studio/questions/question-card";
import { questionRecords } from "@/features/studio/questions/question-model";
import { MessageExcerpt } from "./message-excerpts";
import { messagePointerKey } from "./composer-draft-store";
import { SavedCitationReferences } from "./citations/citation-followup";
import { PassageReferenceButton } from "./attachments/passage-followup";
import { MessageArtifactReferences } from "@/features/studio/artifacts/artifact-reference";

export const ConversationTurn = memo(function ConversationTurn({
  turn,
  documents,
  active,
  atOrigin,
  running,
  busy,
  userRef,
  agentRef,
  onCopy,
  onDecision,
  workspaceId,
  threadId,
  onOpenDocument,
  onRewriteApplied,
  onAnswer,
  canvasQuestions,
  canvasApprovals,
}: {
  turn: ConversationTurnModel;
  documents?: ConversationDocument[];
  active: boolean;
  atOrigin?: boolean;
  running: boolean;
  busy: boolean;
  userRef?: React.Ref<HTMLElement>;
  agentRef?: React.Ref<HTMLElement>;
  onCopy: (text: string) => void | Promise<void>;
  onDecision: (runId: string, approvalId: string, decision: ApprovalDecision, note?: string) => Promise<void>;
  workspaceId: string;
  threadId: string | null;
  onOpenDocument: OpenReviewDocument;
  onRewriteApplied: () => void;
  canvasApprovals?: readonly string[];
  canvasQuestions?: readonly string[];
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const approvals = approvalRecords(turn.events, turn.status).filter(record => !canvasApprovals?.includes(record.id));
  const rewrite = turn.artifactReferences?.find(reference => reference.selection);
  const hasUserContent = Boolean(turn.input.trim() || turn.messageReferences?.length || turn.passageReference || turn.attachments.length > 0 || turn.artifactReferences?.length || turn.citationReferences?.length);

  return (
    <section className="conversation-turn" data-run-id={turn.runId} data-source-current={atOrigin || undefined}
      tabIndex={atOrigin ? -1 : undefined} aria-label={atOrigin ? (locale === "zh" ? "首次检索时的对话" : "Original conversation turn") : undefined} data-entering={turn.optimistic || undefined} data-active={active || undefined}>
      {atOrigin && <div className="citation-origin-caption">{locale === "zh" ? "首次检索时的提问" : "Question that led to this source"}</div>}
      {hasUserContent && (
        <article className="user-turn" tabIndex={-1} ref={userRef} aria-label={t("You said")}>
          <div className="user-message">
            {turn.messageReferences?.map(part => <MessageExcerpt key={messagePointerKey(part)} part={part}
              returnTo={threadId && turn.runId ? { threadId, runId: turn.runId, speaker: "user" } : undefined} />)}
            {turn.passageReference && <PassageReferenceButton allowFollowup reference={turn.passageReference} />}
            {!!turn.citationReferences?.length && <SavedCitationReferences references={turn.citationReferences} />}
            {Boolean(turn.artifactReferences?.length) && <MessageArtifactReferences references={turn.artifactReferences ?? []} />}
            <MessageAttachments attachments={turn.attachments} />
            {turn.input && <p>{turn.input}</p>}
          </div>
        </article>
      )}
      <article className="agent-turn" tabIndex={-1} ref={agentRef} aria-label={t("Agent response")}>
        <div className="agent-turn-content">
          <RunOutput
            events={turn.events}
            status={turn.status}
            runId={turn.runId}
            running={running}
            assistantText={turn.assistantText}
            documentReference={turn.status === "completed" ? turn.artifactReferences?.[0] : undefined}
            passageReference={turn.status === "completed" ? turn.passageReference : undefined}
            attachments={turn.status === "completed" ? turn.attachments : undefined}
            documentLinks={documents?.map(document => <button key={document.id} type="button" className={styles.result}
              onClick={() => onOpenDocument(document.id)} aria-controls="canvas-panel-artifact">
              <FileText size={16} aria-hidden/><strong title={document.title}>{document.title}</strong>
              <span>{locale === "zh" ? "在画布中打开" : "Open in Canvas"}</span><PanelRightOpen size={15} aria-hidden/>
            </button>)}
            onCopy={onCopy}
            interaction={turn.runId && questionRecords(turn.events, turn.status).filter(record => !canvasQuestions?.includes(record.id)).map((record) => <QuestionCard key={record.id} record={record} runStatus={turn.status}
              draftScope={threadId ? { workspaceId, threadId, runId: turn.runId! } : null} onAnswer={(answer, skip) => onAnswer(turn.runId!, record.id, answer, skip)} />)}
          />
          {rewrite && threadId && turn.runId && turn.status === "completed" && turn.assistantText.trim() &&
            <RewriteReview key={turn.runId} runId={turn.runId} workspaceId={workspaceId} threadId={threadId}
              reference={rewrite} replacement={turn.assistantText} onApplied={onRewriteApplied} onOpenDocument={onOpenDocument} />}
          {turn.runId && approvals.map((record) => <ApprovalCard key={record.id} record={record} busy={busy} onDecision={(decision, note) => onDecision(turn.runId!, record.id, decision, note)} />)}
        </div>
      </article>
    </section>
  );
});
