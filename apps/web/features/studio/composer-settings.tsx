"use client";

import type { ProviderModelProfile, ReasoningEffort } from "@alcuin/sdk";
import { Check, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type CSSProperties, type Ref } from "react";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./composer-settings.module.css";

const effortNames = {
  none: ["Off", "关闭"], low: ["Low", "低"], medium: ["Medium", "中"], high: ["High", "高"],
  xhigh: ["Extra high", "超高"], max: ["Max", "最高"],
} as const;

export type ComposerSettingsHandle = { openImageModels(): void };

export function ComposerSettings({ modelLabel, model, defaultModel, effort, models, disabled, requiresImage = false, modelListRef, catalogError, onModel, onEffort }: {
  modelLabel: string;
  model: string;
  defaultModel: string;
  effort: string;
  models: ProviderModelProfile[];
  disabled: boolean;
  requiresImage?: boolean;
  modelListRef?: Ref<ComposerSettingsHandle>;
  catalogError: string | null;
  onModel: (value: string) => void;
  onEffort: (value: ReasoningEffort | null) => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"effort" | "models">("effort");
  const directOpen = useRef(false);
  useImperativeHandle(modelListRef, () => ({
    openImageModels() {
      directOpen.current = true;
      setView("models");
      setOpen(true);
    },
  }), []);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const modelButton = useRef<HTMLButtonElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const modelList = useRef<HTMLDivElement>(null);
  const id = useId();
  const selected = models.find(profile => profile.id === (model || defaultModel));
  const levels = selected?.reasoning_efforts ?? [];
  const effective = effort || selected?.default_reasoning_effort;
  const index = levels.findIndex(level => level === effective);
  const label = effective && effective in effortNames ? effortNames[effective as keyof typeof effortNames][zh ? 1 : 0] : t("Default");
  const modelListLabel = zh ? "选择模型" : "Select model";
  const pickerLabel = zh ? "模型与推理强度" : "Model and reasoning effort";
  const effortLabel = zh ? "推理强度" : "Reasoning effort";
  const defaultProfile = models.find(profile => profile.id === defaultModel);
  const options = [
    { value: "", label: t("Default"), profile: defaultProfile },
    ...models.map(profile => ({ value: profile.id, label: profile.label, profile })),
  ].map(option => ({ ...option, supportsImage: option.profile?.input_modalities.includes("image") }));
  const eligible = options.filter(option => !disabled && !(requiresImage && option.supportsImage !== true));
  const focusOption = (eligible.find(option => option.value === model) ?? eligible[0])?.value;
  const showEffort = levels.length > 1 || Boolean(effective && effective !== "none");
  const stop = levels.length > 1 && index >= 0 ? index / (levels.length - 1) : 0;

  function close() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  useLayoutEffect(() => {
    const menu = panel.current;
    const anchor = trigger.current;
    const pane = anchor?.closest(".conversation-pane");
    if (!open || !menu || !pane || !anchor) return;
    const page = menu.querySelector<HTMLElement>('[data-active="true"]');
    const viewport = window.visualViewport;
    function place() {
      if (!menu || !pane || !anchor) return;
      if (page) menu.style.setProperty("--picker-height", Math.ceil(page.offsetHeight + 2) + "px");
      const bounds = pane.getBoundingClientRect();
      const target = anchor.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const viewportLeft = viewport?.offsetLeft ?? 0;
      const viewportRight = viewportLeft + (viewport?.width ?? window.innerWidth);
      menu.style.setProperty("--picker-room", target.top - Math.max(bounds.top, top) - 8 + "px");
      const right = Math.min(target.right, bounds.right - 8, viewportRight - 8);
      const left = Math.max(bounds.left + 8, viewportLeft + 8, right - menu.offsetWidth);
      menu.style.right = (target.right - left - menu.offsetWidth) + "px";
    }
    place();
    const observer = new ResizeObserver(place);
    observer.observe(pane);
    observer.observe(anchor);
    const composer = anchor.closest(".studio-composer");
    if (composer) observer.observe(composer);
    if (page) observer.observe(page);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
    };
  }, [open, view, selected]);

  useLayoutEffect(() => {
    if (!open) return;
    if (panel.current) panel.current.scrollTop = 0;
    if (view === "models") {
      const item = modelList.current?.querySelector<HTMLButtonElement>('[tabindex="0"]');
      (item ?? panel.current)?.focus({ preventScroll: true });
      if (item && panel.current) {
        const bottom = item.getBoundingClientRect().bottom - panel.current.getBoundingClientRect().bottom;
        if (bottom > 0) panel.current.scrollTop += bottom + 8;
      }
    }
    if (view === "effort") {
      const first = modelButton.current?.disabled ? panel.current : modelButton.current;
      first?.focus({ preventScroll: true });
    }
  }, [open, view, focusOption]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return <div ref={root} className={styles.root} data-effort={effective} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.preventDefault(); event.stopPropagation();
      if (view === "models" && !directOpen.current) setView("effort"); else close();
    }
  }}>
    <button type="button" className={styles.chip} ref={trigger} aria-haspopup="dialog" aria-expanded={open}
      aria-controls={id} aria-label={[pickerLabel, modelLabel, showEffort && label].filter(Boolean).join(" · ")}
      title={[modelLabel, showEffort && label].filter(Boolean).join(" · ")}
      onClick={() => { if (open) close(); else { directOpen.current = false; setView("effort"); setOpen(true); } }}>
      <span className={styles.chipModel}>{modelLabel}</span>{showEffort && <span className={styles.accent}>{label}</span>}
    </button>
    <div id={id} ref={panel} className={styles.panel} tabIndex={-1} role="dialog" aria-label={pickerLabel}
      data-open={open} aria-hidden={!open} inert={!open}>
      <div className={styles.modelsPage} data-active={view === "models"} inert={view !== "models"} aria-hidden={view !== "models"}>
        <button type="button" className={styles.caption} onClick={() => setView("effort")}
          aria-label={zh ? "返回推理强度" : "Back to reasoning effort"}>
          <ChevronLeft size={14} aria-hidden />{modelListLabel}
        </button>
        <div role="listbox" aria-label={modelListLabel} ref={modelList} onKeyDown={event => {
          const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]:enabled'));
          const current = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "ArrowDown" ? (current + 1) % items.length :
            event.key === "ArrowUp" ? (current - 1 + items.length) % items.length :
            event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
          if (next >= 0) { event.preventDefault(); items[next]?.focus(); }
        }}>
          {options.map((option, index) => <button type="button" key={option.value} role="option"
            aria-label={option.value || !defaultProfile ? option.label : option.label + " · " + defaultProfile.label}
            aria-describedby={requiresImage ? id + "-cap-" + index : undefined}
            aria-selected={option.value === model} tabIndex={option.value === focusOption ? 0 : -1}
            className={styles.option} disabled={disabled || (requiresImage && option.supportsImage !== true)} onClick={() => { onModel(option.value); setView("effort"); }}>
            <span>{option.label}{!option.value && defaultProfile && <small>{defaultProfile.label}</small>}
              {requiresImage && <small id={id + "-cap-" + index}>{option.supportsImage === undefined
                ? (zh ? "图片支持未知" : "Image support unknown") : option.supportsImage
                ? (zh ? "支持图片" : "Supports images")
                : (zh ? "仅支持文本" : "Text only")}</small>}</span>
            {option.value === model && <Check size={16} aria-hidden />}
          </button>)}
        </div>
      </div>
      <div className={styles.controls} data-active={view === "effort"} inert={view !== "effort"} aria-hidden={view !== "effort"}>
        {showEffort && <strong key={label} className={styles.level}>{label}</strong>}
        {(model || effort) && !disabled && <button className={styles.reset} type="button" disabled={requiresImage && options[0].supportsImage !== true}
          title={zh ? "恢复默认值" : "Restore defaults"} aria-label={zh ? "恢复默认值" : "Restore defaults"}
          onClick={() => { onModel(""); onEffort(null); if (modelButton.current?.disabled) close(); else modelButton.current?.focus(); }}><RotateCcw size={15} aria-hidden /></button>}
        <button type="button" ref={modelButton} className={styles.model} disabled={disabled || !models.length}
          aria-haspopup="listbox" aria-label={modelListLabel + " · " + modelLabel} onClick={() => { directOpen.current = false; setView("models"); }}>
          {modelLabel}{models.length > 0 && <ChevronRight size={14} aria-hidden />}
        </button>
        {levels.length > 1 && <div className={styles.track} style={{ "--stop": stop } as CSSProperties}>
          <span className={styles.rail} aria-hidden>
            <span className={styles.fill}><span className={styles.thumb}/></span>
            <span className={styles.ticks}>{levels.map(level => <i key={level}/>)}</span>
          </span>
          <input ref={slider} type="range" min={0} max={levels.length - 1} step={1} value={Math.max(index, 0)}
            aria-label={effortLabel} aria-valuetext={label} disabled={disabled} onChange={event => {
              const level = levels[event.currentTarget.valueAsNumber];
              if (level) onEffort(level);
            }}/>
        </div>}
        {catalogError && <p role="status" className={styles.error}>{catalogError}</p>}
      </div>
    </div>
  </div>;
}
