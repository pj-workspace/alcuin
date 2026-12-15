"use client";

import { ArrowDown, ArrowUp, GripVertical, LoaderCircle, Play, Plus, Save, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useI18n } from "@/shared/lib/i18n";
import { taskCopy } from "./task-copy";
import type { TaskPlanDraft } from "./task-session-reducer";

export function TaskPlanEditor({
  draft,
  busy = false,
  submitDisabled = false,
  onChange,
  onSave,
  onCancel,
  submitLabel,
  maxSteps = 32,
  proposal = false,
  toolbar,
  onPreview,
  returningFromReview = false,
}: {
  draft: TaskPlanDraft;
  busy?: boolean;
  submitDisabled?: boolean;
  onChange: (draft: TaskPlanDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  submitLabel?: string;
  maxSteps?: number;
  proposal?: boolean;
  toolbar?: ReactNode;
  onPreview?: () => void;
  returningFromReview?: boolean;
}) {
  const { locale } = useI18n();
  const copy = taskCopy(locale);
  const list = useRef<HTMLOListElement>(null);
  // Apply and Confirm occupy the same spot. Guard the newly mounted footer
  // against a second tap (touch clicks can arrive with detail === 1).
  const [settling, setSettling] = useState(returningFromReview);
  useEffect(() => {
    if (!settling) return;
    const timer = window.setTimeout(() => setSettling(false), 400);
    return () => window.clearTimeout(timer);
  }, [settling]);
  const positions = useRef<number[] | null>(null);
  useLayoutEffect(() => {
    const previous = positions.current;
    if (!previous || !list.current) return;
    positions.current = null;
    Array.from(list.current.children).forEach((row, index) => {
      const dy = previous[index] - row.getBoundingClientRect().top;
      if (dy) row.animate([{ translate: `0 ${dy}px` }, { translate: "none" }], { duration: 180, easing: "ease-out" });
    });
  }, [draft.steps]);
  const valid = draft.goal.trim().length > 0 && draft.steps.length > 0 && draft.steps.length <= maxSteps && draft.steps.every((step) => step.title.trim().length > 0);

  const updateStep = (index: number, patch: Partial<TaskPlanDraft["steps"][number]>) => {
    const steps = draft.steps.map((step, stepIndex) => stepIndex === index ? { ...step, ...patch } : step);
    onChange({ ...draft, steps: normalizeOrdinals(steps) });
  };
  const moveStep = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= draft.steps.length) return;
    const steps = [...draft.steps];
    if (proposal && list.current && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const tops = Array.from(list.current.children, row => row.getBoundingClientRect().top);
      [tops[index], tops[target]] = [tops[target], tops[index]];
      positions.current = tops;
    }
    [steps[index], steps[target]] = [steps[target], steps[index]];
    onChange({ ...draft, steps: normalizeOrdinals(steps) });
  };
  const removeStep = (index: number) => {
    onChange({ ...draft, steps: normalizeOrdinals(draft.steps.filter((_, stepIndex) => stepIndex !== index)) });
  };
  const addStep = () => {
    const id = typeof crypto !== "undefined" && "randomUUID" in crypto
      ? `draft:${crypto.randomUUID()}`
      : `draft:${Date.now()}:${draft.steps.length}`;
    onChange({
      ...draft,
      steps: [...draft.steps, { id, title: "", description: "", ordinal: draft.steps.length }],
    });
  };

  const TitleField = proposal ? "textarea" : "input";
  const fields = (
    <>
      <label className="task-plan-goal">
        <span>{copy.task}</span>
        <textarea rows={2} value={draft.goal} disabled={busy} onChange={(event) => onChange({ ...draft, goal: event.target.value })} />
      </label>
      <ol className="task-plan-draft-list" ref={list}>
        {draft.steps.map((step, index) => (
          <li className="task-plan-draft-row" key={step.id}>
            {!proposal && <span className="task-plan-drag-handle" aria-hidden><GripVertical size={14} /></span>}
            <span className="task-plan-draft-number">{proposal ? index + 1 : String(index + 1).padStart(2, "0")}</span>
            <span className="task-plan-draft-fields">
              <TitleField
                className="task-plan-title"
                rows={proposal ? 1 : undefined}
                aria-label={`${copy.stepTitle} ${index + 1}`}
                value={step.title}
                disabled={busy}
                placeholder={copy.stepTitle}
                onChange={(event) => updateStep(index, { title: event.target.value })}
              />
              <textarea
                aria-label={`${copy.stepDescription} ${index + 1}`}
                rows={proposal ? 1 : 2}
                value={step.description}
                disabled={busy}
                placeholder={copy.stepDescription}
                onChange={(event) => updateStep(index, { description: event.target.value })}
              />
            </span>
            <span className="task-plan-draft-actions">
              <button type="button" onClick={() => moveStep(index, -1)} disabled={busy || index === 0} aria-label={`${copy.moveUp}: ${step.title}`}><ArrowUp size={12} /></button>
              <button type="button" onClick={() => moveStep(index, 1)} disabled={busy || index === draft.steps.length - 1} aria-label={`${copy.moveDown}: ${step.title}`}><ArrowDown size={12} /></button>
              <button type="button" className="danger" onClick={() => removeStep(index)} disabled={busy || draft.steps.length === 1} aria-label={`${copy.removeStep}: ${step.title}`}><Trash2 size={12} /></button>
            </span>
          </li>
        ))}
      </ol>
      <button type="button" className="task-add-step" onClick={addStep} disabled={busy || draft.steps.length >= maxSteps}><Plus size={13} />{copy.addStep}</button>
    </>
  );

  return (
    <form className="task-plan-editor" onSubmit={(event) => {
      event.preventDefault();
      if (!valid || busy || settling) return;
      if (onPreview) onPreview();
      else if (!submitDisabled) onSave();
    }}>
      {proposal ? <div className="proposal-scroll">{toolbar}{fields}</div> : (
        <><header><div><small>{copy.plan}</small><h3>{copy.editPlan}</h3></div><p>{copy.editHint}</p></header>{fields}</>
      )}
      <footer>
        <button type="button" className="task-editor-cancel" onClick={onCancel} disabled={busy || settling}>
          {proposal ? (locale === "zh" ? "放弃草稿" : "Discard draft") : copy.cancel}
        </button>
        {onPreview ? (
          <button type="submit" className="task-editor-save" disabled={busy || !valid}>
            <Sparkles size={14} />{locale === "zh" ? "预览调整" : "Preview changes"}
          </button>
        ) : (
          <button type="submit" className="task-editor-save" disabled={busy || settling || submitDisabled || !valid}
            onClick={event => { if (proposal && event.detail > 1) event.preventDefault(); }}>
            {busy || submitDisabled ? <LoaderCircle className="task-control-spinner" size={13} /> : proposal ? <Play size={14} /> : <Save size={13} />}{submitLabel ?? copy.savePlan}
          </button>
        )}
      </footer>
    </form>
  );
}

function normalizeOrdinals(steps: TaskPlanDraft["steps"]): TaskPlanDraft["steps"] {
  return steps.map((step, index) => ({ ...step, ordinal: index }));
}
