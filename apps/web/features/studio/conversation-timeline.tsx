"use client";

import type { ConversationDocument } from "./artifacts/artifact-workspace-model";
import type { OpenReviewDocument } from "./artifacts/rewrite-review";
import type { ReactNode, RefObject } from "react";

import { AgentPresenceOrb } from "@/features/studio/agent-presence-orb";
import { ConversationTurn } from "@/features/studio/conversation-turn";
import type { ConversationTurn as ConversationTurnModel } from "@/features/studio/thread-session-reducer";
import { useI18n } from "@/shared/lib/i18n";

export function ConversationTimeline({
  turns,
  documentsByRun,
  originRun,
  workspaceName,
  threadTitle,
  activeRunId,
  running,
  busy,
  anchorRef,
  endRef,
  spacerPx,
  onCopy,
  onDecision,
  workspaceId,
  threadId,
  onOpenDocument,
  onRewriteApplied,
  onAnswer,
  canvasQuestions,
  canvasApprovals,
  emptyState,
}: {
  turns: ConversationTurnModel[];
  documentsByRun?: ReadonlyMap<string, ConversationDocument[]>;
  originRun?: string;
  workspaceName: string;
  threadTitle: string;
  activeRunId: string | null;
  running: boolean;
  busy: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  endRef: RefObject<HTMLElement | null>;
  spacerPx: number;
  onCopy: (text: string) => void | Promise<void>;
  onDecision: (runId: string, approvalId: string, decision: "approved" | "denied", note?: string) => Promise<void>;
  workspaceId: string;
  threadId: string | null;
  onOpenDocument: OpenReviewDocument;
  onRewriteApplied: () => void;
  canvasApprovals?: ReadonlyMap<string, string[]>;
  canvasQuestions?: ReadonlyMap<string, string[]>;
  onAnswer: (runId: string, inputId: string, answer: string, skip: boolean) => Promise<void>;
  emptyState?: ReactNode;
}) {
  const { t } = useI18n();
  const latestIndex = turns.length - 1;
  return (
    <div className="conversation-inner" role="log" aria-label={t("Conversation history")} aria-busy={running}>
      {turns.length > 0 && <div className="thread-meta"><span>{workspaceName}</span><i />{threadTitle}<i />{t("Now")}</div>}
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
          documents={turn.status === "completed" && turn.runId ? documentsByRun?.get(turn.runId) : undefined}
          atOrigin={Boolean(originRun && originRun === turn.runId)}
          active={index === latestIndex}
          running={running && turn.runId === activeRunId}
          busy={busy}
          userRef={index === latestIndex ? anchorRef : undefined}
          agentRef={index === latestIndex ? endRef : undefined}
          onCopy={onCopy}
          onDecision={onDecision}
          workspaceId={workspaceId}
          threadId={threadId}
          onOpenDocument={onOpenDocument}
          onRewriteApplied={onRewriteApplied}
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
  );
}
