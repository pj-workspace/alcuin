"use client";

import { useLayoutEffect, useRef } from "react";
import { ArrowUp, Check, ChevronRight, Minus, PencilLine, Square, Undo2 } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import { AgentPresenceOrb } from "../agent-presence-orb";
import { planChanges, type PlanChange } from "./plan-changes";
import type { TaskProposalController } from "./use-task-proposal";

type Step = { title: string; description: string };

function StepList({ steps, previous, changes }: {
  steps: Step[]; previous?: Step[]; changes?: PlanChange[];
}) {
  const zh = useI18n().locale === "zh";
  const rows = changes ?? steps.map((_, index): PlanChange => ({ kind: "unchanged", beforeIndex: index, afterIndex: index }));
  return (
    <ol className="proposal-review-list">
      {rows.map(({ beforeIndex, afterIndex, kind }) => {
        const old = beforeIndex === null ? undefined : previous?.[beforeIndex];
        const step = afterIndex === null ? old : steps[afterIndex];
        if (!step) return null;
        const position = afterIndex ?? beforeIndex!;
        const label = kind === "removed" ? (zh ? "移除" : "Removed")
          : kind === "added" ? (zh ? "新增" : "Added")
          : kind === "edited" ? (zh ? "修改" : "Edited")
          : kind === "moved" ? (zh ? `原第 ${beforeIndex! + 1} 步` : `Was step ${beforeIndex! + 1}`) : "";
        return (
          <li key={afterIndex ?? `removed:${position}`} data-change={kind}>
            <span className="proposal-index">{kind === "removed" ? <Minus size={13} /> : position + 1}</span>
            <div>
              {label && <span className="proposal-kind">{label}</span>}
              <strong>{step.title}</strong>
              {kind === "edited" && old && old.title !== step.title && <del>{old.title}</del>}
              {kind === "edited" && old?.description && old.description !== step.description && <del>{old.description}</del>}
              {step.description && <p>{step.description}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function AppliedRequest({ proposal, confirming }: { proposal: TaskProposalController; confirming: boolean }) {
  const zh = useI18n().locale === "zh";
  if (!proposal.undo || !proposal.draft) return null;
  const previous = proposal.undo.draft.steps;
  return (
    <div className="proposal-applied">
      <details>
        <summary><ChevronRight size={14} />{zh ? "已应用调整" : "Changes applied"}</summary>
        <p>{proposal.undo.instruction}</p>
        <StepList previous={previous} steps={proposal.draft.steps} changes={planChanges(previous, proposal.draft.steps)} />
      </details>
      <button type="button" disabled={confirming} aria-label={zh ? "撤销调整" : "Undo changes"} onClick={proposal.undoChanges}>
        <Undo2 size={14} />{zh ? "撤销" : "Undo"}
      </button>
    </div>
  );
}

export function PlanRefinement({ proposal }: { proposal: TaskProposalController }) {
  const zh = useI18n().locale === "zh";
  const { draft, refinement } = proposal;
  const input = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const phase = refinement?.phase;
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
    const focus = phase === "preview" ? heading : phase === "pending" ? stop : input;
    focus.current?.focus({ preventScroll: true });
  }, [phase]);
  if (!draft || !refinement) return null;
  const pending = refinement.phase === "pending";
  const preview = refinement.phase === "preview" ? refinement : null;
  const instruction = refinement.instruction;
  const count = preview?.changes.filter(change => change.kind !== "unchanged").length ?? 0;
  const canSubmit = !pending && Boolean(instruction.trim());
  const back = () => pending || preview ? proposal.editRequest() : proposal.discardChanges();

  return (
    <div className="proposal-refinement" onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
      event.stopPropagation();
      back();
    }}>
      <div className="proposal-scroll" ref={scroll}>
        {preview ? (
          <div className="proposal-review">
            <div className="proposal-request">
              <p>{instruction}</p>
              <button type="button" aria-label={zh ? "修改要求" : "Edit request"} onClick={back}>
                <PencilLine size={16} />
              </button>
            </div>
            <h3 ref={heading} tabIndex={-1}>
              {zh ? `${count} 处调整` : `${count} proposed ${count === 1 ? "change" : "changes"}`}
            </h3>
            <StepList steps={preview.result.steps} previous={draft.steps} changes={preview.changes} />
          </div>
        ) : (
          <>
            <form className="proposal-request-input" onSubmit={event => {
              event.preventDefault();
              if (canSubmit) void proposal.previewChanges();
            }}>
              <label>
                <span>{zh ? "想怎么调整计划？" : "How should the plan change?"}</span>
                <textarea ref={input} rows={3} maxLength={2000} readOnly={pending}
                  placeholder={zh ? "比如，先核对信息来源，再写摘要。" : "For example, verify sources before writing the summary."}
                  value={instruction} onChange={event => proposal.editRequest(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault();
                      if (canSubmit) event.currentTarget.form?.requestSubmit();
                    }
                  }} />
              </label>
              {refinement.phase === "error" && <p role="alert">{zh ? "没能生成调整建议。原计划已保留，可以重试。" : "Couldn’t suggest changes. Your plan is intact. Try again."}</p>}
              {refinement.phase === "same" && <p role="status">{zh ? "步骤没有变化。可以换一种说法再试。" : "No changes to the steps. Try a different request."}</p>}
              <div className="proposal-actions">
                {pending ? (
                  <>
                    <span className="proposal-working" role="status"><AgentPresenceOrb state="breathing" active size={20} />{zh ? "正在调整…" : "Refining…"}</span>
                    <button key="stop" type="button" ref={stop} onClick={back} aria-label={zh ? "停止调整" : "Stop refining"}><Square size={12} />{zh ? "停止" : "Stop"}</button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={back} aria-label={zh ? "取消调整" : "Cancel refinement"}>{zh ? "取消" : "Cancel"}</button>
                    <button type="submit" className="proposal-primary" disabled={!canSubmit}>
                      {zh ? "预览调整" : "Preview changes"}<ArrowUp size={15} />
                    </button>
                  </>
                )}
              </div>
            </form>
            <h3>{zh ? "当前计划" : "Current plan"}</h3>
            <p className="proposal-current-goal">{draft.goal}</p>
            <StepList steps={draft.steps} />
          </>
        )}
      </div>
      {preview && (
        <footer className="proposal-actions">
          <button type="button" onClick={proposal.discardChanges}>{zh ? "放弃调整" : "Discard changes"}</button>
          <button type="button" className="proposal-primary" onClick={proposal.applyChanges}>
            <Check size={15} />{zh ? "应用调整" : "Apply changes"}
          </button>
        </footer>
      )}
    </div>
  );
}
