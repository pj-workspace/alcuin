"use client";

import { ArrowUp, ChevronRight, ListChecks, MessageCircle } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import { AgentPresenceOrb } from "../agent-presence-orb";
import { effortNames } from "../run-profile-model";
import type { TaskProposalController } from "./use-task-proposal";

type Props = { proposal: TaskProposalController; onOpen(): void };

export function ProposalSummary({ proposal, onOpen }: Props) {
  const zh = useI18n().locale === "zh";
  const { refinement, undo, draft } = proposal;
  const working = proposal.phase === "generating" || refinement?.phase === "pending";
  const status = proposal.phase === "error" ? (zh ? "计划生成失败" : "Couldn’t prepare a plan")
    : proposal.phase === "generating" ? (zh ? "正在拆解目标…" : "Working out the steps…")
    : refinement?.phase === "pending" ? (zh ? "正在调整计划…" : "Refining the plan…")
    : refinement?.phase === "preview" ? (zh ? "有调整建议待查看" : "Suggested changes ready")
    : (zh ? "计划草稿" : "Draft plan");
  return (
    <div className="task-conversation-start">
      <div className="user-turn"><div className="user-message"><small>{zh ? "任务目标" : "Task goal"}</small><p>{proposal.goal}</p></div></div>
      <div className="proposal-summary">
        <button type="button" onClick={onOpen}>
          <AgentPresenceOrb state={working ? "breathing" : "weaving"} active={working} size={21} />
          {status}<ChevronRight size={14} />
        </button>
        {draft && <>
          {draft.goal.trim() !== proposal.goal && <p>{draft.goal}</p>}
          <ol>{draft.steps.map((step, index) => (
            <li key={step.id}><span>{index + 1}</span>{step.title.trim() || (zh ? "未命名步骤" : "Untitled step")}</li>
          ))}</ol>
          {undo && <blockquote>{undo.instruction}</blockquote>}
          <small>{zh ? "尚未执行，可继续调整步骤。" : "Not started. You can still change the steps."}</small>
        </>}
      </div>
    </div>
  );
}

/** Keep plan instructions out of the conversation draft, including while the canvas is hidden. */
export function ProposalComposer({ proposal, model, onOpen, onChat, busy }: Props & {
  model: string; onChat(): void; busy: boolean;
}) {
  const zh = useI18n().locale === "zh";
  const effort = proposal.profile.reasoning_effort;
  const canSubmit = !busy && proposal.canRefine && Boolean(proposal.requestText?.trim());
  const reviewing = Boolean(proposal.refinement);
  const label = zh ? "补充计划调整要求" : "Request a plan change";
  return (
    <form className="composer proposal-composer" onSubmit={event => {
      event.preventDefault();
      if (!canSubmit || reviewing) return;
      onOpen();
      void proposal.previewChanges();
    }}>
      {reviewing ? (
        <button className="proposal-review-link" type="button" onClick={onOpen}>
          <ListChecks size={16} />
          {proposal.refinement?.phase === "preview"
            ? (zh ? "查看调整建议" : "Review suggested changes")
            : (zh ? "继续调整计划" : "Continue refining the plan")}
          <ChevronRight size={14} />
        </button>
      ) : (
        <textarea aria-label={label} placeholder={zh ? "想调整哪一步？" : "What should change in the plan?"}
          disabled={busy} rows={1} maxLength={2000} value={proposal.requestText ?? ""}
          onChange={event => proposal.setRequestText(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
              event.preventDefault();
              if (canSubmit) event.currentTarget.form?.requestSubmit();
            }
          }} />
      )}
      <div>
        <button type="button" disabled={busy} onClick={onChat}><MessageCircle size={15} />{zh ? "回到对话" : "Back to chat"}</button>
        <button type="button" className="proposal-model" onClick={onOpen} aria-label={zh ? "查看当前计划" : "Review current plan"}>
          <span>{model}</span>{effort && <em>{effortNames[effort][zh ? 1 : 0]}</em>}
        </button>
        {!reviewing && <button className="send-button" type="submit" disabled={!canSubmit} aria-label={label}><ArrowUp size={17} /></button>}
      </div>
    </form>
  );
}
