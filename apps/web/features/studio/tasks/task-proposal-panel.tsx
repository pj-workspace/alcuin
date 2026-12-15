"use client";

import { useLayoutEffect, useRef } from "react";
import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import { Bookmark, Check, FilePenLine, ListChecks, RotateCcw, Sparkles, X } from "lucide-react";

import { useI18n } from "@/shared/lib/i18n";
import { AgentPresenceOrb } from "@/features/studio/agent-presence-orb";
import { TaskPlanEditor } from "./task-plan-editor";
import { AppliedRequest, PlanRefinement } from "./plan-refinement";
import type { TaskProposalController } from "./use-task-proposal";
import "./task-proposal.css";

gsap.registerPlugin(useGSAP);

export function TaskProposalPanel({ proposal, confirming, confirmDisabled, onConfirm, onClose, onPark }: {
  proposal: TaskProposalController;
  confirming: boolean;
  confirmDisabled: boolean;
  onConfirm: () => void;
  onClose: () => void;
  onPark: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const root = useRef<HTMLElement>(null);
  const refine = useRef<HTMLButtonElement>(null);
  const refining = Boolean(proposal.refinement);
  const { persistence } = proposal.recovery;
  const previous = useRef(refining);
  useLayoutEffect(() => {
    if (previous.current && !refining) refine.current?.focus({ preventScroll: true });
    previous.current = refining;
  }, [refining]);
  useGSAP(() => {
    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => {
      gsap.fromTo(root.current, { opacity: 0, y: 8 }, { opacity: 1, y: 0, duration: 0.22, ease: "power2.out", clearProps: "opacity,transform" });
    });
    return () => media.revert();
  }, { scope: root, dependencies: [proposal.phase], revertOnUpdate: true });

  return (
    <section className="task-proposal" ref={root} aria-label={zh ? "任务计划预览" : "Task plan preview"}>
      <header className="proposal-heading">
        <span className="proposal-symbol"><ListChecks size={18} /></span>
        <div>
          <h2>{zh ? "任务计划" : "Task plan"}</h2>
          <small>{zh ? "确认后才会执行" : "Starts only after confirmation"}</small>
        </div>
        {proposal.draft && !refining && (
          <button className="proposal-refine" ref={refine} disabled={confirming || !proposal.canRefine} onClick={() => proposal.editRequest()}>
            <Sparkles size={15} />{zh ? "请 AI 调整" : "Refine plan"}
          </button>
        )}
        <button className="icon-button quiet" disabled={confirming} onClick={onClose} aria-label={zh ? "关闭计划" : "Close plan"}><X size={16} /></button>
      </header>
      {proposal.draft && <div className="proposal-storage">
        <span data-storage={persistence}>
          {persistence === "session" ? <><Check size={14} />{zh ? "草稿已存至此标签页" : "Draft saved in this tab"}</>
            : persistence === "memory" ? (zh ? "仅本页保留，刷新会丢失" : "Kept in memory until reload")
            : (zh ? "正在保存…" : "Saving…")}
        </span>
        <button type="button" onClick={onPark} disabled={confirming || !proposal.recovery.key}>
          <Bookmark size={14} />{zh ? "稍后继续" : "Save for later"}
        </button>
      </div>}
      {proposal.phase === "generating" ? (
        <div className="proposal-generating proposal-scroll" role="status">
          <AgentPresenceOrb state="breathing" active size={38} />
          <h3>{zh ? "正在拆解你的目标…" : "Working out the steps…"}</h3>
          <blockquote>{proposal.goal}</blockquote>
          <div className="proposal-skeleton" aria-hidden="true"><i /><i /><i /></div>
          <button className="button secondary" onClick={onClose}>{zh ? "取消生成" : "Cancel generation"}</button>
        </div>
      ) : proposal.phase === "error" ? (
        <div className="proposal-error proposal-scroll" role="alert">
          <h3>{zh ? "这次没能生成计划" : "Couldn’t prepare this plan"}</h3>
          <p>{zh ? "可以重试，或自行写下步骤后执行。" : "Try again, or write the steps yourself."}</p>
          <details><summary>{zh ? "查看原因" : "Details"}</summary><p>{proposal.error}</p></details>
          <div><button className="button secondary" onClick={() => void proposal.generate(proposal.goal, proposal.profile)}><RotateCcw size={14} />{zh ? "重试" : "Retry"}</button><button className="button secondary" onClick={proposal.writeManually}><FilePenLine size={14} />{zh ? "手动写计划" : "Write a plan"}</button></div>
        </div>
      ) : refining ? <PlanRefinement proposal={proposal} /> : proposal.draft ? (
        <TaskPlanEditor proposal draft={proposal.draft} maxSteps={8} busy={confirming}
          returningFromReview={Boolean(proposal.undo)}
          toolbar={<AppliedRequest proposal={proposal} confirming={confirming} />}
          onPreview={proposal.requestText?.trim() ? proposal.previewChanges : undefined}
          submitDisabled={confirmDisabled} onChange={proposal.changeDraft} onSave={onConfirm}
          onCancel={() => { proposal.recovery.clear(); onClose(); }} submitLabel={zh ? "确认并执行" : "Confirm & run"} />
      ) : null}
    </section>
  );
}
