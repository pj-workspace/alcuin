"use client";

import { Check, ChevronDown, CornerDownRight, ListOrdered, MessageSquarePlus, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import { useI18n } from "@/shared/lib/i18n";
import { useComposerPickerPosition } from "../use-composer-picker-position";
import type { guidanceDestinations } from "./task-projection";
import styles from "./guidance-picker.module.css";

export function GuidancePicker({ destinations, selectedId, disabled, onChoose }: {
  destinations: ReturnType<typeof guidanceDestinations>;
  selectedId: string | null;
  disabled: boolean;
  onChoose: (id: string | null) => void;
}) {
  const zh = useI18n().locale === "zh";
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !disabled;
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = destinations.find(item => !item.reserved && item.step.id === selectedId);
  const label = selected ? (zh ? `第 ${selected.number} 步` : `Step ${selected.number}`)
    : selectedId !== null ? (zh ? "重新选择" : "Choose again") : (zh ? "指定步骤" : "Choose step");
  const title = zh ? "补充给哪一步？" : "Where should this go?";
  const { trigger, panel } = useComposerPickerPosition(open);

  useEffect(() => {
    if (!expanded) return;
    const closeOutside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setExpanded(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [expanded]);

  useLayoutEffect(() => {
    const menu = panel.current;
    if (!open || !menu || (menu.contains(document.activeElement) && document.activeElement?.matches(":enabled"))) return;
    const choice = menu.querySelector<HTMLButtonElement>('[aria-checked="true"]:enabled')
      ?? menu.querySelector<HTMLButtonElement>("button:enabled");
    choice?.focus({ preventScroll: true });
    choice?.scrollIntoView({ block: "nearest" });
  }, [open, destinations, panel]);

  function choose(stepId: string | null) {
    setExpanded(false);
    onChoose(stepId);
  }
  return <div ref={root} className={styles.root}
    onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setExpanded(false); }}
    onKeyDown={e => {
      if (e.key === "Escape" && open) {
        e.stopPropagation();
        e.preventDefault();
        setExpanded(false);
        trigger.current?.focus({ preventScroll: true });
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      if (!open) { setExpanded(true); return; }
      const items = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const index = items.findIndex(item => item === document.activeElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1
        : (index + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next]?.focus();
    }}>
    <button type="button" className={styles.trigger} ref={trigger} aria-haspopup="menu"
      aria-expanded={open} aria-controls={id} disabled={disabled}
      aria-label={selected ? `${label} · ${selected.step.title}` : label}
      title={selected?.step.title ?? title} data-selected={!!selected}
      onClick={() => setExpanded(!open)}>
      <span key={label}>{label}</span><ChevronDown size={14} aria-hidden />
    </button>
    <div role="menu" aria-label={title} id={id} className={styles.panel} ref={panel}
      inert={!open} aria-hidden={!open} data-open={open}>
      <div className={styles.title} aria-hidden>{title}</div>
      <button type="button" role="menuitemradio" aria-checked={selectedId === null} tabIndex={-1}
        onClick={() => choose(null)}>
        <ListOrdered size={17} aria-hidden />
        <span>{zh ? "按顺序处理" : "In order"}<small>{zh ? "用于下一个未指定补充的步骤或重试" : "Next available step or retry"}</small></span>
        {selectedId === null && <Check size={16} aria-hidden />}
      </button>
      {destinations.map(({ step, number, reserved }) => (
        <button type="button" key={step.id} role="menuitemradio" aria-checked={selected?.step.id === step.id}
          tabIndex={-1} disabled={reserved} onClick={() => choose(step.id)}>
          <span className={styles.number}>{number}</span>
          <span dir="auto">{step.title}{reserved && <small>{zh ? "已有补充" : "Already has guidance"}</small>}</span>
          {reserved ? <MessageSquarePlus size={15} aria-hidden /> : selected?.step.id === step.id && <Check size={16} aria-hidden />}
        </button>
      ))}
    </div>
  </div>;
}

export function StepGuidanceButton({ onClick }: { onClick: () => void }) {
  const zh = useI18n().locale === "zh";
  return <button type="button" className={styles.prompt} onClick={onClick}>
    <MessageSquarePlus size={15} aria-hidden />{zh ? "给这一步补充要求" : "Add guidance to this step"}
  </button>;
}

export function GuidanceAddress({ title, disabled, loading, onClear }: {
  title?: string;
  disabled: boolean;
  loading: boolean;
  onClear: () => void;
}) {
  const zh = useI18n().locale === "zh";
  const info = title ?? (loading ? (zh ? "正在核对指定步骤…" : "Checking the selected step…")
    : (zh ? "原步骤已无法接收补充。请重新选择或移除指定步骤。" : "This step can’t take guidance now. Choose another step or remove the selection."));
  return <div className={styles.target} data-guidance-address="" data-invalid={!title && !loading}>
    <CornerDownRight size={15} aria-hidden />
    <span role="status" key={info} title={info} dir="auto">{info}</span>
    <button type="button" disabled={disabled} onClick={onClear}
      aria-label={zh ? "移除指定步骤" : "Remove selected step"}><X size={15} aria-hidden /></button>
  </div>;
}

export function guidanceFailure(zh: boolean) {
  return zh ? "未能确认是否送达。草稿已保留，请先查看补充记录。" : "Couldn’t confirm delivery. Check your guidance history before resending the saved draft.";
}
