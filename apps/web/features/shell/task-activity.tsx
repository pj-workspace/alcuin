"use client";

import type { TaskActivityItem, TaskActivityScope, TaskStatus, Thread } from "@alcuin/contracts";
import {
  ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleHelp, CirclePause, CircleStop,
  ListChecks, LoaderCircle, RefreshCw, ShieldQuestion, X,
} from "lucide-react";
import Link from "next/link";
import { useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { requestHref } from "./request-trip";
import { threadTitleText } from "./thread-title-model";
import { useTaskActivity } from "./use-task-activity";
import styles from "./task-activity.module.css";

const statusNames = {
  draft: ["Draft", "草稿"], planning: ["Planning", "规划中"], ready: ["Ready to start", "待开始"],
  running: ["Running", "执行中"], pause_requested: ["Pausing", "正在暂停"], paused: ["Paused", "已暂停"],
  waiting_for_approval: ["Needs approval", "等你确认"], waiting_for_user: ["Needs an answer", "等你回答"],
  cancel_requested: ["Stopping", "正在停止"], cancelled: ["Stopped", "已停止"],
  completed: ["Completed", "已完成"], failed: ["Failed", "执行失败"],
} satisfies Record<TaskStatus, [string, string]>;

function ActivityIcon({ item }: { item: TaskActivityItem }) {
  const { status, total_steps, completed_steps } = item;
  const Icon = {
    waiting_for_user: CircleHelp, waiting_for_approval: ShieldQuestion, completed: CircleCheck,
    paused: CirclePause, failed: CircleAlert, cancelled: CircleStop, draft: CircleDashed, ready: CircleDashed,
    planning: null, running: null, pause_requested: null, cancel_requested: null,
  }[status];
  if (Icon) return <Icon aria-hidden size={19} strokeWidth={1.8} />;
  const progress = total_steps ? completed_steps / total_steps : 0;
  return <svg viewBox="0 0 20 20" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
    <circle cx="10" cy="10" r="8" opacity=".18" />
    <circle className={styles.arc} cx="10" cy="10" r="8" pathLength="100" strokeDasharray="100"
      strokeDashoffset={100 - progress * 100} transform="rotate(-90 10 10)" strokeLinecap="round" />
    <circle className={styles.pulse} cx="10" cy="10" r="2.5" stroke="none" fill="currentColor" />
  </svg>;
}

export function TaskActivity({ workspaceId, currentTaskStatus, threads, onVisit }: {
  workspaceId: string;
  currentTaskStatus?: string;
  threads: Thread[];
  onVisit: (item: TaskActivityItem) => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "任务" : "Tasks";
  const refresh = zh ? "刷新任务" : "Refresh tasks";
  const dismiss = zh ? "关闭任务列表" : "Close tasks";
  const labels = zh ? { all: "全部", open: "进行中", finished: "已结束" }
    : { all: "All tasks", open: "In progress", finished: "Finished" };
  const [view, setView] = useState<TaskActivityScope | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const countLabel = useId();
  const { page, busy, count, list, hasUpdates, failure, load } = useTaskActivity(workspaceId, view, currentTaskStatus);
  const counter = count ? (zh ? count + " 项进行中" : count + " in progress") : "";
  const titles = useMemo(() => new Map(threads.map(t => [t.id, threadTitleText(t, locale)])), [threads, locale]);
  const format = useMemo(() => {
    const lang = zh ? "zh-CN" : "en-US";
    const time = new Intl.DateTimeFormat(lang, { hour: "numeric", minute: "2-digit" });
    const date = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric" });
    const full = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });
    return function updatedTime(value: string) {
      const instant = new Date(value);
      if (!Number.isFinite(instant.getTime())) return null;
      const today = new Date();
      const short = instant.toDateString() === today.toDateString() ? time : date;
      return <time dateTime={value} title={full.format(instant)}>{short.format(instant)}</time>;
    };
  }, [zh]);
  function close() {
    const modal = dialog.current;
    if (!modal?.open) return;
    modal.close();
    // Keep the rows in place through the native dialog's exit transition.
    void Promise.allSettled(modal.getAnimations().map(animation => animation.finished)).then(() => {
      if (modal.isConnected && !modal.open) setView(null);
    });
  }
  function navigate(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") { event.stopPropagation(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = Array.from(list.current?.querySelectorAll("a") ?? []);
    if (!rows.length) return;
    event.preventDefault();
    const index = rows.findIndex(row => row === document.activeElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    rows[index < 0 ? (step === 1 ? 0 : rows.length - 1) : (index + step + rows.length) % rows.length].focus();
  }
  const empty = {
    all: zh ? "还没有任务。在对话中选择「先做计划」，确认后就能在这里查看进度。" : "No tasks yet. Choose “Plan first” in chat and confirm the plan to track it here.",
    open: zh ? "目前没有进行中的任务" : "No tasks in progress",
    finished: zh ? "还没有已结束的任务" : "No finished tasks yet",
  };
  return <>
    <button type="button" className={styles.launch} title={counter || title} aria-label={title}
      aria-describedby={counter ? countLabel : undefined} aria-haspopup="dialog" aria-expanded={view !== null}
      onClick={event => { event.currentTarget.focus(); setView("all"); dialog.current?.showModal(); }}>
      <ListChecks size={16} aria-hidden /><span>{title}</span>
      {counter && <span className={styles.count} id={countLabel} key={count}>{counter}</span>}
    </button>
    <dialog className={styles.dialog} ref={dialog} aria-label={title} onKeyDown={navigate}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div className={styles.panel}>
        <header>
          <h2>{title}</h2>
          <button type="button" title={refresh} aria-label={refresh} aria-disabled={Boolean(busy)}
            onClick={() => { if (!busy) void load("refresh"); }}><RefreshCw size={16} aria-hidden className={busy === "refresh" ? styles.spin : ""} /></button>
          <button type="button" title={dismiss} aria-label={dismiss} onClick={close}><X size={19} aria-hidden /></button>
        </header>
        <div className={styles.filters}>
          {(["all", "open", "finished"] as const).map(key => <button type="button" key={key}
            aria-pressed={key === view} onClick={() => setView(key)}>{labels[key]}</button>)}
        </div>
        {failure && <div className={styles.notice} role="status">
          <span>{failure === "more" ? (zh ? "没能加载更早的任务" : "Couldn’t load older tasks")
            : page ? (zh ? "更新失败，以下是上次的进度" : "Couldn’t refresh. Showing the last update.")
              : (zh ? "暂时无法加载任务" : "Couldn’t load tasks")}</span>
          <button type="button" disabled={Boolean(busy)} onClick={() => void load(failure)}>{zh ? "重试" : "Try again"}</button>
        </div>}
        {!failure && hasUpdates && <div className={styles.notice} role="status">
          <span>{zh ? "任务有新进展" : "Task progress has changed"}</span>
          <button type="button" onClick={() => void load("refresh")}>{zh ? "查看最新" : "Show latest"}</button>
        </div>}
        <div className={styles.list} ref={list} key={view} aria-busy={Boolean(busy)}>
          {view && !page && !failure && <div role="status" className={styles.empty}>
            <LoaderCircle aria-hidden className={styles.spin} size={17} />{zh ? "正在加载任务…" : "Loading tasks…"}
          </div>}
          {view && page?.items.length === 0 && !failure && <p className={styles.empty}>{empty[view]}</p>}
          {page?.items.map(item => {
            const thread = titles.get(item.thread_id);
            const name = item.title === "[REDACTED]" ? (zh ? "已隐藏任务标题" : "Task title hidden") : item.title;
            const step = item.current_step_title !== "[REDACTED]" && item.current_step_title;
            const detail = step && step !== name ? step : thread && thread !== name ? thread : null;
            const href = requestHref(item);
            return <Link className={styles.row} href={href} key={item.task_id} data-state={item.status}
              prefetch={false} scroll={false} onNavigate={e => {
                if (window.location.pathname + window.location.search === href) {
                  e.preventDefault();
                  window.dispatchEvent(new Event("alcuin:reveal-task"));
                }
                onVisit(item);
                close();
              }}>
              <span className={styles.icon} key={item.status}><ActivityIcon item={item} /></span>
              <span className={styles.copy}>
                <strong title={name}>{name}</strong>
                <span className={styles.meta}>
                  <span className={styles.state}>{statusNames[item.status][zh ? 1 : 0]}</span>
                  {item.total_steps > 0 && <span className={styles.steps}>{item.completed_steps}/{item.total_steps}{zh ? " 步" : item.total_steps === 1 ? " step" : " steps"}</span>}
                  {detail && <span className={styles.detail} title={detail}>{detail}</span>}
                </span>
              </span>
              {format(item.updated_at)}<ChevronRight size={15} aria-hidden />
            </Link>;
          })}
          {page?.next_cursor && failure !== "more" && <button type="button" className={styles.more} disabled={!!busy}
            onClick={() => void load("more")}>{busy === "more" ? (zh ? "加载中…" : "Loading…") : (zh ? "加载更多" : "Load more")}</button>}
        </div>
      </div>
    </dialog>
  </>;
}
