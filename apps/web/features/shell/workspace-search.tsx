"use client";

import type { Thread } from "@alcuin/contracts";
import { ArrowDown, ArrowUp, CornerDownLeft, MessageSquare, Search, UserRound, Bot, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n, type MessageKey } from "@/shared/lib/i18n";
import { threadTitleText } from "./thread-title-model";
import type { Surface } from "./workbench";
import styles from "./workspace-search.module.css";

type Hit = Awaited<ReturnType<typeof alcuinApi.searchMessages>>[number];
type Result = { key: string; text: string; detail?: string; createdAt?: string; icon: LucideIcon; group: string; open: () => void };

function highlight(text: string, query: string) {
  if (!query) return text;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "giu")).map((part, index) =>
    index % 2 ? <mark key={index}>{part}</mark> : part);
}

export function WorkspaceSearch({ pages, threads, onPage, onThread, onMessage, onClose }: {
  pages: { id: Surface; label: MessageKey; icon: LucideIcon }[];
  threads: Thread[];
  onPage: (page: Surface) => void;
  onThread: (thread: Thread) => void;
  onMessage: (hit: Hit, query: string) => void;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const label = zh ? "搜索工作区" : "Search workspace";
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const closing = useRef(false);
  const dates = useMemo(() => {
    const language = zh ? "zh-CN" : "en-US";
    const formatter = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(language, options);
    return {
      today: formatter({ hour: "numeric", minute: "2-digit" }),
      recent: formatter({ month: "short", day: "numeric" }),
      earlier: formatter({ year: "numeric", month: "short", day: "numeric" }),
      full: formatter({ dateStyle: "full", timeStyle: "long" }),
    };
  }, [zh]);
  const listId = useId();
  const [value, setValue] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState<{ query: string; hits: Hit[]; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const query = value.trim();

  useEffect(() => {
    const modal = dialog.current;
    const previous = document.activeElement;
    const viewport = window.visualViewport;
    const fitViewport = () => {
      if (viewport) modal?.style.setProperty("--search-viewport", `${viewport.height}px`);
    };
    fitViewport();
    viewport?.addEventListener("resize", fitViewport);
    modal?.showModal();
    input.current?.focus();
    return () => {
      viewport?.removeEventListener("resize", fitViewport);
      modal?.close();
      if (document.activeElement === document.body && previous instanceof HTMLElement && previous.isConnected) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const hits = await alcuinApi.searchMessages(query, controller.signal);
        if (!controller.signal.aborted) setSearch({ query, hits });
      } catch {
        if (!controller.signal.aborted) setSearch({ query, hits: [], failed: true });
      }
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, attempt]);

  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase());
  const results: Result[] = [];
  for (const thread of threads) {
    const text = threadTitleText(thread, locale);
    if (matches(text)) results.push({ key: `thread-${thread.id}`, text, icon: MessageSquare,
      group: query ? (zh ? "会话" : "Conversations") : t("Recent threads"), open: () => onThread(thread) });
    if (results.length === 5) break;
  }
  for (const page of pages) {
    if (matches(t(page.label)) || matches(page.id)) results.push({ key: page.id, text: t(page.label), icon: page.icon,
      group: zh ? "页面" : "Pages", open: () => onPage(page.id) });
  }
  if (query && search?.query === query) for (const hit of search.hits) {
    const speaker = hit.role === "user" ? (zh ? "你" : "You") : (zh ? "助手" : "Assistant");
    results.push({ key: `message-${hit.run_id}-${hit.role}`, text: hit.excerpt,
      createdAt: hit.created_at, detail: `${speaker} · ${threadTitleText({ title: hit.thread_title }, locale)}`,
      icon: hit.role === "user" ? UserRound : Bot, group: zh ? "消息" : "Messages", open: () => onMessage(hit, query) });
  }
  const index = Math.max(0, results.findIndex(item => item.key === selected));
  const activeId = results[index] ? `${listId}-${index}` : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId, selected]);
  function timestamp(iso: string) {
    const date = new Date(iso);
    if (Number.isNaN(date.valueOf())) return null;
    const now = new Date();
    const format = date.toDateString() === now.toDateString() ? dates.today :
      date.getFullYear() === now.getFullYear() ? dates.recent : dates.earlier;
    return <time dateTime={iso} title={dates.full.format(date)}>{format.format(date)}</time>;
  }
  async function close(afterClose?: () => void) {
    const modal = dialog.current;
    if (!modal?.open || closing.current) return;
    closing.current = true;
    modal.dataset.closing = "true";
    if (window.matchMedia("(prefers-reduced-motion: no-preference)").matches) {
      const exit = modal.animate([{ opacity: 1 }, { opacity: 0, transform: "translateY(-3px)" }],
        { duration: 140, easing: "ease-in", fill: "forwards" });
      await exit.finished.catch(() => {});
    }
    if (!modal.isConnected || !modal.open) return;
    modal.close();
    onClose();
    afterClose?.();
  }
  function open(item: Result) { void close(item.open); }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "Enter") { event.preventDefault(); open(results[index]); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelected(results[(index + delta + results.length) % results.length].key);
    }
  }
  const pending = query && search?.query !== query;
  const failed = query && search?.query === query && search.failed;
  const status = pending ? (zh ? "正在搜索消息…" : "Searching messages…") : failed ?
    (zh ? "暂时无法搜索消息。" : "Message search is unavailable.") : !results.length ?
    (zh ? "没有找到匹配结果。" : "No matching results.") : "";
  return <dialog className={styles.dialog} ref={dialog} aria-label={label}
    onKeyDownCapture={event => {
      if (closing.current) { event.preventDefault(); event.stopPropagation(); }
    }}
    onKeyDown={event => {
      if (event.key === "Escape") event.stopPropagation();
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); event.stopPropagation();
        if (!event.repeat) void close();
      }
    }}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className={styles.panel}>
      <div className={styles.field}>
        <Search size={18} aria-hidden="true" />
        <input ref={input} type="text" role="combobox" aria-label={label} aria-expanded="true" aria-autocomplete="list"
          aria-controls={listId} aria-activedescendant={activeId} autoComplete="off" maxLength={200}
          placeholder={zh ? "搜索消息、会话和页面…" : "Search messages, conversations, and pages…"}
          value={value} onChange={event => { setValue(event.target.value); setSelected(null); if (event.target.value.trim() !== query) setSearch(undefined); }}
          onKeyDown={keyDown} />
        <button type="button" className="icon-button quiet" onClick={() => void close()} aria-label={t("Close")}><X size={16} /></button>
      </div>
      <div className={styles.scroll}>
        <div role="listbox" id={listId} aria-label={zh ? "搜索结果" : "Search results"}>
          {results.map((item, position) => <div key={item.key} role="presentation">
            {results[position - 1]?.group !== item.group && <h3 aria-hidden="true">{item.group}</h3>}
            <button type="button" role="option" id={`${listId}-${position}`} aria-selected={index === position}
              tabIndex={-1} className={styles.result} onClick={() => open(item)}>
              <item.icon size={15} aria-hidden="true" />
              <span>{item.detail && <small><span title={item.detail}>{item.detail}</span>{item.createdAt && timestamp(item.createdAt)}</small>}<span>{highlight(item.text, query)}</span></span>
            </button>
          </div>)}
        </div>
        <div className={styles.feedback}>
          <p role="status" className={styles.status}>{status}</p>
          {failed && <button type="button" className={styles.retry} onClick={() => {
            input.current?.focus({ preventScroll: true });
            setSearch(undefined);
            setAttempt(current => current + 1);
          }}>{zh ? "重试" : "Retry"}</button>}
        </div>
      </div>
      <footer><span><kbd><ArrowUp size={11}/></kbd><kbd><ArrowDown size={11}/></kbd>{zh ? "选择" : "Navigate"}</span>
        <span><kbd><CornerDownLeft size={11}/></kbd>{zh ? "打开" : "Open"}</span>
        <span><kbd>Esc</kbd>{t("Close")}</span></footer>
    </div>
  </dialog>;
}
