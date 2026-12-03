"use client";

import { composerDrafts, messagePointerKey, EMPTY_COMPOSER_DRAFT } from "../studio/composer-draft-store";
import type { Thread } from "@alcuin/contracts";
import { Check, Square, ArrowDown, ArrowUp, CornerDownLeft, MessageSquare, Search, UserRound, Bot, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n, type MessageKey } from "@/shared/lib/i18n";
import { threadTitleText } from "./thread-title-model";
import type { Surface } from "./workbench";
import styles from "./workspace-search.module.css";

export type SearchScope = "thread" | "workspace";
type Hit = Awaited<ReturnType<typeof alcuinApi.searchMessages>>[number];
type Result = { hit?: Hit; key: string; text: string; detail?: string; createdAt?: string; icon: LucideIcon; group: string; open: () => void };

function highlight(text: string, query: string) {
  if (!query) return text;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.split(new RegExp(`(${escaped})`, "giu")).map((part, index) =>
    index % 2 ? <mark key={index}>{part}</mark> : part);
}

export function WorkspaceSearch({ originHref, restoreLauncher, activeThreadId, initialScope = "workspace", initialQuery = "", initialSelectedKey = null, draftKey, pages, threads, onPage, onThread, onMessage, onClose }: {
  originHref: string;
  restoreLauncher?: () => void;
  activeThreadId?: string | null;
  initialScope?: SearchScope;
  initialQuery?: string;
  initialSelectedKey?: string | null;
  draftKey: string | null;
  pages: { id: Surface; label: MessageKey; icon: LucideIcon }[];
  threads: Thread[];
  onPage: (page: Surface) => void;
  onThread: (thread: Thread) => void;
  onMessage: (hit: Hit, query: string, scope: SearchScope, selectedKey: string) => void;
  onClose: () => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const [requestedScope, setScope] = useState(initialScope);
  const scope = activeThreadId ? requestedScope : "workspace";
  const threadId = scope === "thread" ? activeThreadId ?? undefined : undefined;
  const label = threadId ? (zh ? "搜索此对话" : "Search this conversation") : zh ? "搜索工作区" : "Search workspace";
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const closing = useRef(false);
  const threadById = useMemo(() => new Map(threads.map(thread => [thread.id, thread])), [threads]);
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
  const [value, setValue] = useState(initialQuery);
  const [selected, setSelected] = useState<string | null>(initialSelectedKey);
  const [search, setSearch] = useState<{ query: string; threadId?: string; picking: boolean; hits: Hit[]; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const query = value.trim();
  const draft = useSyncExternalStore(composerDrafts.subscribe, () => draftKey ? composerDrafts.read(draftKey) : EMPTY_COMPOSER_DRAFT, () => EMPTY_COMPOSER_DRAFT);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Hit[]>([]);
  const existing = new Set(draft.messages.map(item => messagePointerKey(item.pointer)));
  const pickedKeys = new Set(picked.map(messagePointerKey));
  const total = existing.size + picked.filter(hit => !existing.has(messagePointerKey(hit))).length;
  const isPicked = (hit: Hit) => existing.has(messagePointerKey(hit)) || pickedKeys.has(messagePointerKey(hit));
  function toggle(hit: Hit) {
    const key = messagePointerKey(hit);
    if (existing.has(key)) return;
    if (pickedKeys.has(key)) setPicked(picked.filter(item => messagePointerKey(item) !== key));
    else if (total < 4) setPicked([...picked, hit]);
  }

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
        const hits = await alcuinApi.searchMessages(query, controller.signal, { quotableOnly: picking, threadId });
        if (!controller.signal.aborted) setSearch({ query, threadId, picking, hits });
      } catch {
        if (!controller.signal.aborted) setSearch({ query, threadId, picking, hits: [], failed: true });
      }
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, threadId, picking, attempt]);

  const currentSearch = search?.query === query && search.picking === picking && search.threadId === threadId ? search : undefined;
  const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase());
  const results: Result[] = [];
  for (const thread of picking || threadId ? [] : threads) {
    const text = threadTitleText(thread, locale);
    if (matches(text)) results.push({ key: `thread-${thread.id}`, text, icon: MessageSquare,
      group: query ? (zh ? "会话" : "Conversations") : t("Recent threads"), open: () => onThread(thread) });
    if (results.length === 5) break;
  }
  if (query && currentSearch) for (const hit of currentSearch.hits) {
    if (threadId && hit.thread_id !== threadId) continue;
    const speaker = hit.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
    const thread = threadById.get(hit.thread_id);
    const name = threadTitleText(thread?.title === hit.thread_title ? thread : { title: hit.thread_title }, locale);
    const key = `message-${hit.run_id}-${hit.role}`;
    results.push({ hit, key, text: hit.excerpt,
      createdAt: hit.created_at, detail: `${speaker} · ${name}`,
      icon: hit.role === "user" ? UserRound : Bot, group: zh ? "消息" : "Messages", open: () => onMessage(hit, query, scope, key) });
  }
  for (const page of !query || picking || threadId ? [] : pages) {
    if (matches(t(page.label)) || matches(page.id)) results.push({ key: page.id, text: t(page.label), icon: page.icon,
      group: zh ? "页面" : "Pages", open: () => onPage(page.id) });
  }
  const selectedIndex = results.findIndex(item => item.key === selected);
  const waitingForSelection = selected?.startsWith("message-") && selectedIndex < 0 && !currentSearch;
  const index = waitingForSelection ? -1 : Math.max(0, selectedIndex);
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
    if (window.location.pathname + window.location.search !== originHref) return;
    if (afterClose) afterClose(); else restoreLauncher?.();
  }
  function open(item: Result) { if (picking && item.hit) toggle(item.hit); else void close(item.open); }
  function keyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "Enter") { event.preventDefault(); if (results[index]) open(results[index]); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setSelected(results[(index + delta + results.length) % results.length].key);
    }
  }
  const pending = query && !currentSearch;
  const failed = query && currentSearch?.failed;
  const status = pending ? (zh ? "正在搜索消息…" : "Searching messages…") : failed ?
    (zh ? "暂时无法搜索消息。" : "Message search is unavailable.") : !results.length ?
    !query ? (zh ? "输入关键词搜索消息。" : "Enter a keyword to search messages.") :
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
          placeholder={picking ? (zh ? "搜索想引用的原话…" : "Search for words to quote…")
            : threadId ? (zh ? "搜索此对话中的消息…" : "Search messages in this conversation…")
            : (zh ? "搜索消息、会话和页面…" : "Search messages, conversations, and pages…")}
          value={value} onChange={event => { setValue(event.target.value); setSelected(null); if (event.target.value.trim() !== query) setSearch(undefined); }}
          onKeyDown={keyDown} />
        <button type="button" className="icon-button quiet" onClick={() => void close()} aria-label={t("Close")}><X size={16} /></button>
      </div>
      {activeThreadId && <div role="group" aria-label={zh ? "搜索范围" : "Search scope"} className={styles.scopes}>
        {(["thread", "workspace"] as const).map(option => <button key={option} type="button" aria-pressed={scope === option}
          onClick={() => {
            if (scope !== option) { setScope(option); setSelected(null); setSearch(undefined); }
            input.current?.focus({ preventScroll: true });
          }}>
          {option === "thread" ? (zh ? "此对话" : "This conversation") : (zh ? "整个工作区" : "Entire workspace")}
        </button>)}
      </div>}
      {draftKey && <div className={styles.selection}>
        <button type="button" className={styles.retry} aria-pressed={picking} onClick={() => {
          setPicking(!picking); setPicked([]); setSelected(null); input.current?.focus();
        }}>{zh ? "选择消息片段" : "Select excerpts"}</button>
        {picking && <><span role="status">{zh ? `已选 ${total}/4` : `${total}/4 selected`}</span>
          <button type="button" className={styles.confirm} disabled={!picked.length} onClick={() => {
            if (window.location.pathname + window.location.search === originHref &&
              document.querySelector<HTMLTextAreaElement>("textarea[data-message-draft-key]")?.dataset.messageDraftKey === draftKey &&
              composerDrafts.addMessages(draftKey, picked)) void close(() => {
              const composer = document.querySelector<HTMLTextAreaElement>("textarea[data-message-draft-key]");
              if (composer?.dataset.messageDraftKey === draftKey) composer.focus({ preventScroll: true });
            });
          }}>{zh ? "加入草稿" : "Add to draft"}</button>
          <small>{zh ? "发送后，能查看当前对话的人也能读到所选片段。" : "Once sent, anyone who can view this conversation can read the selected excerpts."}</small>
        </>}
      </div>}
      <div className={styles.scroll}>
        <div role="listbox" aria-multiselectable={picking || undefined} id={listId} aria-label={zh ? "搜索结果" : "Search results"}>
          {results.map((item, position) => <div key={item.key} role="presentation">
            {results[position - 1]?.group !== item.group && <h3 aria-hidden="true">{item.group}</h3>}
            <button type="button" role="option" id={`${listId}-${position}`} aria-selected={picking && item.hit ? isPicked(item.hit) : index === position}
              data-active={index === position || undefined}
              aria-disabled={picking && item.hit ? existing.has(messagePointerKey(item.hit)) || (!isPicked(item.hit) && total >= 4) : undefined}
              tabIndex={-1} className={styles.result} onClick={() => open(item)}>
              {picking && item.hit ? isPicked(item.hit) ? <Check size={15} aria-hidden="true"/> : <Square size={15} aria-hidden="true"/> : <item.icon size={15} aria-hidden="true" />}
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
        <span><kbd><CornerDownLeft size={11}/></kbd>{picking ? (zh ? "勾选" : "Select") : (zh ? "打开" : "Open")}</span>
        <span><kbd>Esc</kbd>{t("Close")}</span></footer>
    </div>
  </dialog>;
}
