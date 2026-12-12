"use client";

import { Blocks, Bookmark, BookOpen, Check, Globe, ImagePlus, ListChecks, Mic, Paperclip, Plus, type LucideIcon } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./composer-menu.module.css";

type ExtensionAction = { key: string; label: string; description: string };

type Props = {
  contentAvailable: boolean;
  onWebSearch?: () => void;
  onSavedPassages?: () => void;
  onAttach: () => void;
  onVoice: () => void;
  onCreateImage: () => void;
  onPlan: () => void;
  plan: boolean;
  planBlocked: boolean;
  trigger: RefObject<HTMLButtonElement | null>;
  voiceAvailable: boolean;
  imageAvailable: boolean;
  imageTitle: string;
  imagePhase: string;
  contextDescription: string;
  onContext: () => void;
  extensions: ExtensionAction[];
  onExtension: (key: string) => void;
};

function Action({ icon: Icon, label, description, disabled, pressed, title, onClick }: {
  icon: LucideIcon; label: string; description: string; disabled?: boolean;
  pressed?: boolean; title?: string; onClick: () => void;
}) {
  const id = useId();
  return <button type="button" className={styles.action} aria-label={label} aria-describedby={id}
    disabled={disabled} aria-pressed={pressed} title={title} onClick={onClick}>
    <Icon size={17} strokeWidth={1.65} aria-hidden />
    <span className={styles.label}>{label}</span>
    <span className={styles.description} id={id}>{description}</span>
    {pressed && <Check size={15} className={styles.check} aria-hidden />}
  </button>;
}

export function MediaComposerMenu({ contentAvailable, onWebSearch, onSavedPassages, onAttach, onVoice, onCreateImage,
  onPlan, plan, planBlocked, trigger, voiceAvailable, imageAvailable, imageTitle, imagePhase,
  contextDescription, onContext, extensions, onExtension }: Props) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const zh = locale === "zh";
  const label = zh ? "添加内容与工具" : "Add content and tools";

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  useLayoutEffect(() => {
    const anchor = root.current;
    const menu = list.current;
    const composer = anchor?.closest(".studio-composer");
    const pane = composer?.closest(".conversation-pane");
    if (!open || !anchor || !menu || !composer || !pane) return;
    const viewport = window.visualViewport;
    const place = () => {
      const bounds = composer.getBoundingClientRect();
      const parent = anchor.getBoundingClientRect();
      const area = pane.getBoundingClientRect();
      const top = viewport?.offsetTop ?? 0;
      const above = bounds.top - Math.max(top, area.top) - 8;
      const below = Math.min(top + (viewport?.height ?? window.innerHeight), area.bottom) - bounds.bottom - 8;
      const down = above < Math.min(menu.scrollHeight, 240) && below > above;
      menu.dataset.below = String(down);
      menu.style.left = (bounds.left - parent.left) + "px";
      menu.style.width = bounds.width + "px";
      menu.style.maxHeight = Math.max(0, down ? below : above) + "px";
      menu.style.setProperty("--menu-offset", (down ? bounds.bottom - parent.bottom : parent.top - bounds.top) + 4 + "px");
    };
    place();
    menu.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true });
    const observer = new ResizeObserver(place);
    observer.observe(composer);
    observer.observe(pane);
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    pane.addEventListener("scroll", place, { passive: true });
    return () => {
      observer.disconnect();
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      pane.removeEventListener("scroll", place);
    };
  }, [open]);

  function close() { setOpen(false); trigger.current?.focus({ preventScroll: true }); }
  function choose(action: () => void) { close(); action(); }

  return <div className={styles.root} ref={root}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); return; }
      if (!open) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      const items = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? []);
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
        (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
      items[next]?.scrollIntoView({ block: "nearest" });
    }}>
    <button ref={trigger} type="button" className="composer-tool" aria-label={label}
      data-image-phase={imageAvailable ? imagePhase : undefined} title={imageAvailable && imagePhase !== "editing" ? imageTitle : label}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>
      <Plus size={18} aria-hidden /><span className="composer-tool-label">{zh ? "添加" : "Add"}</span>
    </button>
    {open && <div id={id} ref={list} className={styles.menu} role="group" aria-label={label}>
      {(contentAvailable || onWebSearch) && <div role="group" aria-label={zh ? "添加" : "Add"}>
        <div className={styles.groupLabel} aria-hidden>{zh ? "添加" : "Add"}</div>
        {contentAvailable && <Action icon={Paperclip} label={t("Attach files")} description={zh ? "从设备选择图片或文档" : "Choose images or documents"} onClick={() => choose(onAttach)} />}
        {contentAvailable && onSavedPassages && <Action icon={Bookmark} label={zh ? "引用收藏" : "Quote saved passages"}
          description={zh ? "把之前收藏的原话加入草稿" : "Add excerpts to this draft"} onClick={() => choose(onSavedPassages)} />}
        {onWebSearch && <Action icon={Globe} label={zh ? "查网页" : "Search the web"} description={zh ? "为这条消息查找公开来源" : "Find public sources for this message"} onClick={() => choose(onWebSearch)} />}
        {contentAvailable && voiceAvailable && <Action icon={Mic} label={zh ? "录音或转写音频" : "Record or transcribe audio"} description={zh ? "将音频转为草稿" : "Turn audio into a draft"} onClick={() => choose(onVoice)} />}
        {contentAvailable && imageAvailable && <Action icon={ImagePlus} label={zh ? "生成图片" : "Generate an image"} description={zh ? "根据描述绘图" : "Create an image from a description"} title={imageTitle} onClick={() => choose(onCreateImage)} />}
      </div>}
      <div role="group" aria-label={zh ? "对话" : "Conversation"}>
        <div className={styles.groupLabel} aria-hidden>{zh ? "对话" : "Conversation"}</div>
        {contentAvailable && <Action icon={ListChecks} label={zh ? "先做计划" : "Plan first"} description={zh ? "确认步骤后开始任务" : "Review the steps before starting"} pressed={plan} disabled={!plan && planBlocked} onClick={() => choose(onPlan)} />}
        <Action icon={BookOpen} label={t("Context")} description={contextDescription} onClick={() => choose(onContext)} />
      </div>
      {contentAvailable && extensions.length > 0 && <div role="group" aria-label={zh ? "插件" : "Plugins"}>
        <div className={styles.groupLabel} aria-hidden>{zh ? "插件" : "Plugins"}</div>
        {extensions.map(action => <Action key={action.key} icon={Blocks} label={action.label} description={action.description} onClick={() => choose(() => onExtension(action.key))} />)}
      </div>}
    </div>}
  </div>;
}
