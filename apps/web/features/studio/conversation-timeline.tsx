"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import { useContext, type ReactNode, type RefObject } from "react";

import { AgentPresenceOrb } from "@/features/studio/agent-presence-orb";
import { CorrectionSources } from "./approvals/correction-sources";
import { AnswerHistoryContext } from "./questions/answer-history-context";
import { ConversationTurn } from "@/features/studio/conversation-turn";
import type { ConversationTurn as ConversationTurnModel } from "@/features/studio/thread-session-reducer";
import type { ConversationDocument } from "./artifacts/artifact-workspace-model";
import type { OpenReviewDocument } from "./artifacts/rewrite-review";
import { pairedAnswerId, pairedRevisionId } from "./message-source-selection";
import { useI18n } from "@/shared/lib/i18n";

export function ConversationTimeline({
  turns,
  documentsByRun,
  originRun,
  workspaceId,
  threadId,
  activeRunId,
  running,
  busy,
  speechAvailable,
  anchorRef,
  endRef,
  spacerPx,
  onCopy,
  onReviseQuestion,
  onRewriteApplied,
  onOpenDocument,
  onDecision,
  onAnswer,
  canvasQuestions,
  canvasApprovals,
  emptyState,
  history,
}: {
  turns: ConversationTurnModel[];
  documentsByRun?: ReadonlyMap<string, ConversationDocument[]>;
  originRun?: string;
  workspaceId: string;
  threadId: string | null;
  activeRunId: string | null;
  running: boolean;
  busy: boolean;
  speechAvailable: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  endRef: RefObject<HTMLElement | null>;
  spacerPx: number;
  onCopy: (text: string) => void | Promise<void>;
  onReviseQuestion?: (runId: string, text: string) => void;
  onRewriteApplied: () => void;
  onOpenDocument: OpenReviewDocument;
  onDecision: (runId: string, approvalId: string, decision: "approved" | "denied", note?: string, correction?: string) => Promise<void>;
  canvasApprovals?: ReadonlyMap<string, string[]>;
  canvasQuestions?: ReadonlyMap<string, string[]>;
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean, reply?: MessageReferencePart) => Promise<void>;
  emptyState?: ReactNode;
  history?: ReactNode;
}) {
  const { t } = useI18n();
  const answers = useContext(AnswerHistoryContext);
  const latestIndex = turns.length - 1;
  const originals = new Map<string, ConversationTurnModel>();
  for (const turn of turns) {
    if (turn.runId && turn.status === "completed" && !turn.optimistic && turn.assistantText.trim()) {
      originals.set(turn.runId, turn);
    }
  }
  function previousReply(turn?: ConversationTurnModel) {
    const id = turn?.replyCorrectionRunId ?? turn?.questionRevision?.runId;
    return id && id !== turn?.runId ? originals.get(id) : undefined;
  }
  return (
    <CorrectionSources.Provider value={turns}>
    <div className="conversation-inner" role="log" aria-label={t("Conversation history")} aria-busy={running}>
      {history}
      {turns.length === 0 ? (emptyState ?? (
        <div className="conversation-empty">
          <AgentPresenceOrb state="breathing" active size={58} className="empty-presence-orb" />
          <h2>{t("Start a conversation")}</h2>
          <p>{t("This thread will keep its context as you continue.")}</p>
        </div>
      )) : turns.map((turn, index) => (
        <ConversationTurn
          key={turn.id}
          turn={turn}
          pairedRevision={pairedRevisionId(threadId, turn.messageReferences, id => previousReply(originals.get(id))?.runId)
            ?? pairedAnswerId(threadId, turn.messageReferences, answers)}
          originalReply={previousReply(turn)}
          documents={turn.status === "completed" && turn.runId ? documentsByRun?.get(turn.runId) : undefined}
          workspaceId={workspaceId}
          threadId={threadId}
          atOrigin={turn.runId === originRun}
          active={index === latestIndex}
          running={running && turn.runId === activeRunId}
          busy={busy}
          speechAvailable={speechAvailable}
          userRef={index === latestIndex ? anchorRef : undefined}
          agentRef={index === latestIndex ? endRef : undefined}
          onCopy={onCopy}
          onReviseQuestion={onReviseQuestion}
          onRewriteApplied={onRewriteApplied}
          onOpenDocument={onOpenDocument}
          onDecision={onDecision}
          canvasApprovals={turn.runId ? canvasApprovals?.get(turn.runId) : undefined}
          canvasQuestions={turn.runId ? canvasQuestions?.get(turn.runId) : undefined}
          onAnswer={onAnswer}
        />
      ))}
      <div className="turn-stream-spacer" style={{ height: spacerPx }} aria-hidden />
      <span className="visually-hidden" role="status" aria-live="polite">
        {running ? t("Agent is responding") : ""}
      </span>
    </div>
    </CorrectionSources.Provider>
  );
}
