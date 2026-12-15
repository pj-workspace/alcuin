"use client";

import type { PendingRequestIndex, PendingRequestItem, Thread } from "@alcuin/contracts";
import { AlcuinApiError, createAlcuinClient } from "@alcuin/sdk";
import { ChevronRight, CircleHelp, Inbox, LoaderCircle, PencilLine, RotateCw, Search, ShieldQuestion, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { API_URL } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { requestDraft, resumeLabel } from "./request-draft";
import { filterRequests, readRequestPages, type InboxPosition, type RequestFilter } from "./request-inbox-model";
import { RequestDialog, RequestPreviewPanel } from "./request-preview";
import { requestHref } from "./request-trip";
import { threadTitleText } from "./thread-title-model";
import styles from "./request-inbox.module.css";

function useInboxPages(workspaceId: string, index: PendingRequestIndex) {
  const [snapshot, setSnapshot] = useState(index);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed" | "unavailable">("loading");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const client = createAlcuinClient({ baseUrl: API_URL, workspaceId });
    queueMicrotask(async () => {
      if (signal.aborted) return;
      if (index.total <= index.items.length) {
        setSnapshot(index);
        setPhase("ready");
        return;
      }
      setPhase("loading");
      try {
        const result = await readRequestPages(after => client.listPendingRequests(
          AbortSignal.any([signal, AbortSignal.timeout(12_000)]), { limit: 50, after },
        ), signal, page => setSnapshot(previous => page.items.length >= previous.items.length ? page : previous));
        if (signal.aborted) return;
        setSnapshot(result);
        setPhase("ready");
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof AlcuinApiError && [401, 403].includes(error.status)) {
          setSnapshot({ items: [], total: 0 });
          setPhase("unavailable");
        } else setPhase("failed");
      }
    });
    return () => controller.abort();
  }, [workspaceId, index, retry]);
  return { snapshot, phase, retry: () => setRetry(n => n + 1) };
}

export function RequestInbox({ workspaceId, index, threads, initial, onClose, onNavigate, refresh }: {
  workspaceId: string;
  index: PendingRequestIndex;
  threads: Thread[];
  initial?: InboxPosition;
  onClose: () => void;
  onNavigate: (item: PendingRequestItem, position: InboxPosition) => void;
  refresh: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const { snapshot, phase, retry } = useInboxPages(workspaceId, index);
  const [filter, setFilter] = useState<RequestFilter>(initial?.filter ?? "all");
  const [query, setQuery] = useState(initial?.query ?? "");
  const [selected, setSelected] = useState<PendingRequestItem>();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const position = useRef(initial);
  const titles = useMemo(() => new Map(threads.filter(thread => thread.workspace_id === workspaceId)
    .map(thread => [thread.id, threadTitleText(thread, locale)])), [threads, workspaceId, locale]);
  const fallback = zh ? "会话" : "Conversation";
  // While this modal is open the editors underneath it are inert. Only the draft
  // kind is needed for filtering. Never read answer text or send a search query.
  const rows = useMemo(() => snapshot.items.map(item => ({
    item, title: titles.get(item.thread_id) || fallback, draft: requestDraft(workspaceId, item),
  })), [snapshot, titles, fallback, workspaceId]);
  const matches = useMemo(() => filterRequests(rows, filter, query), [rows, filter, query]);
  const filters: [RequestFilter, string][] = [["all", zh ? "全部" : "All"], ["question", zh ? "问题" : "Questions"],
    ["approval", zh ? "确认" : "Actions"], ["draft", zh ? "草稿" : "Drafts"]];
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(zh ? "zh-CN" : "en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }), [zh]);

  useLayoutEffect(() => {
    const saved = position.current;
    const body = list.current;
    if (selected || !body || !saved) return;
    const target = body.querySelector<HTMLButtonElement>(`[data-inbox-row="${CSS.escape(saved.row)}"]`);
    if (!target && phase === "loading") return;
    position.current = undefined;
    body.scrollTop = saved.scroll;
    (target ?? search.current)?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [phase, matches, selected]);

  function move(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>("[data-inbox-row]") ?? []);
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? current + 1 : (current < 0 ? buttons.length - 1 : current - 1);
    (next < 0 || next >= buttons.length ? search.current : buttons[next])?.focus();
  }

  function show(item: PendingRequestItem) {
    position.current = { filter, query, row: requestHref(item), scroll: list.current?.scrollTop ?? position.current?.scroll ?? 0 };
    setSelected(item);
  }
  const back = () => setSelected(undefined);
  const noResults = query.trim() ? (zh ? "没有匹配的对话" : "No matching chats")
    : filter === "draft" ? (zh ? "没有未发送的草稿" : "No unfinished drafts")
    : (zh ? "暂无待办" : "Nothing waiting for you");
  return <RequestDialog list={!selected} onClose={onClose} onBack={selected ? back : undefined}>
    {close => selected
      ? <RequestPreviewPanel workspaceId={workspaceId} item={selected} items={matches.map(row => row.item)}
        title={titles.get(selected.thread_id) || fallback} onSelect={show} onClose={close} onBack={back}
        onNavigate={item => onNavigate(item, position.current!)} refresh={refresh} />
      : <div className={styles.inbox} onKeyDown={move}>
        <header>
          <Inbox size={18} aria-hidden /><h2>{zh ? "等你回应" : "Waiting for you"}</h2>
          <span>{snapshot.total}</span>
          <button type="button" onClick={close} aria-label={zh ? "关闭待办" : "Close requests"}><X size={18} aria-hidden /></button>
        </header>
        <div className={styles.search}>
          <Search size={16} aria-hidden />
          <input ref={search} type="search" value={query} maxLength={200} autoComplete="off"
            aria-label={zh ? "搜索对话标题" : "Search chat titles"} placeholder={zh ? "搜索对话标题" : "Search chat titles"}
            onChange={event => { position.current = undefined; setQuery(event.currentTarget.value); list.current?.scrollTo(0, 0); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter" && matches.length) { event.preventDefault(); show(matches[0].item); }
            }} />
          {query && <button type="button" aria-label={zh ? "清除搜索" : "Clear search"}
            onClick={() => { setQuery(""); search.current?.focus(); }}><X size={15} aria-hidden /></button>}
        </div>
        <div role="group" aria-label={zh ? "筛选待办" : "Filter requests"} className={styles.filters}>
          {filters.map(([id, label]) => <button type="button" key={id} aria-pressed={filter === id}
            onClick={() => { position.current = undefined; setFilter(id); list.current?.scrollTo(0, 0); }}>
            {label}{id === "draft" && rows.some(row => row.draft) && <span aria-hidden />}
          </button>)}
        </div>
        <div className={styles.list} ref={list}>
          {phase !== "ready" && <div role="status" className={styles.notice}>
            {phase === "failed" ? <>
              {zh ? "待办未加载完整" : "Some requests couldn’t load"}
              <button type="button" onClick={retry}><RotateCw size={14} aria-hidden />{zh ? "重试" : "Retry"}</button>
            </> : phase === "unavailable" ? (zh ? "暂时无法查看待办" : "Requests unavailable")
              : <><LoaderCircle size={14} aria-hidden />{zh ? "正在更新待办…" : "Updating requests…"}</>}
          </div>}
          {phase === "ready" && !matches.length && <p role="status" className={styles.empty}>{noResults}</p>}
          {matches.map(({ item, title, draft }) => {
            const Icon = item.kind === "approval" ? ShieldQuestion : CircleHelp;
            const date = new Date(item.requested_at);
            const kind = item.kind === "question" ? (zh ? "等你回答" : "Question") : (zh ? "等你确认" : "Action to review");
            return <button type="button" key={requestHref(item)} data-inbox-row={requestHref(item)}
              className={styles.row} onClick={() => show(item)}>
              <Icon size={17} aria-hidden data-kind={item.kind} />
              <span className={styles.label}>
                <bdi title={title}>{title}</bdi>
                <small>{item.task_id && (zh ? "任务 · " : "Task · ")}{kind}</small>
              </span>
              {draft ? <span className={styles.draft}><PencilLine size={13} aria-hidden />
                {draft === "both" ? (zh ? "2 份草稿" : "2 drafts") : resumeLabel(draft, zh)}</span>
                : Number.isFinite(date.getTime()) && <time dateTime={item.requested_at}>{dateFormat.format(date)}</time>}
              <ChevronRight size={15} aria-hidden />
            </button>;
          })}
        </div>
      </div>}
  </RequestDialog>;
}
