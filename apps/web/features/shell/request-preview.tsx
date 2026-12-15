"use client";

import type { PendingRequestItem, PendingRequestPreview } from "@alcuin/contracts";
import { AlcuinApiError, createAlcuinClient } from "@alcuin/sdk";
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, CircleHelp, LoaderCircle, NotebookPen, PencilLine, RotateCw, ShieldQuestion, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { approvalPreviewTitle } from "@/features/studio/approvals/approval-model";
import { API_URL } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { requestHref } from "./request-trip";
import { resumeLabel, useRequestDraft, visitRequest } from "./request-draft";
import styles from "./request-preview.module.css";

type Result = PendingRequestPreview | "gone" | "unavailable" | "failed";

function PreviewText({ data, title, hint }: { data: PendingRequestPreview; title: string; hint?: string }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const visible = (value?: string) => value === "[REDACTED]" ? (zh ? "已隐藏敏感内容" : "Sensitive content hidden") : value;
  const heading = data.kind === "question" ? data.question : data.approval_labels?.[locale]?.title
    || approvalPreviewTitle(data.title ?? "", data.tool ?? "") || (zh ? "检查这次操作" : "Check the proposed action");
  const source = data.task_id ? (zh ? "任务目标" : "Task goal") : (zh ? "你的消息" : "Your message");
  const step = zh && data.task_step_title === "Apply follow-up instructions" ? "按补充要求调整" : data.task_step_title;
  const showThread = title !== data.origin_excerpt && data.origin_excerpt !== "[REDACTED]";
  return <div className={styles.copy}>
    <h2 dir="auto">{visible(heading)}</h2>
    {step && <p className={styles.step}>{zh ? "当前步骤" : "Current step"} · <bdi>{visible(step)}</bdi></p>}
    {(data.origin_excerpt || showThread) && <div className={styles.origin}>
      <span>{data.origin_excerpt ? source : (zh ? "来自对话" : "From chat")}
        {showThread && <> · <bdi title={title}>{title}</bdi></>}</span>
      {data.origin_excerpt && <blockquote dir="auto">{visible(data.origin_excerpt)}</blockquote>}
    </div>}
    {hint && <p className={styles.hint}>{hint}</p>}
  </div>;
}

export function RequestDialog({ list, onClose, onBack, children }: {
  list?: boolean;
  onClose: () => void;
  onBack?: () => void;
  children: (close: () => void) => ReactNode;
}) {
  const zh = useI18n().locale === "zh";
  const [modal, setModal] = useState<HTMLDialogElement | null>(null);
  useLayoutEffect(() => { modal?.showModal(); }, [modal]);
  function close() {
    if (!modal?.open) return;
    modal.close();
    void Promise.allSettled(modal.getAnimations().map(animation => animation.finished)).then(onClose);
  }
  return <dialog className={styles.dialog} ref={setModal} data-list={list || undefined}
    aria-label={list ? (zh ? "全部待办" : "All requests") : (zh ? "待办预览" : "Request preview")}
    onCancel={event => { event.preventDefault(); (onBack ?? close)(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    {children(close)}
  </dialog>;
}

type PreviewProps = {
  workspaceId: string;
  item: PendingRequestItem;
  items: PendingRequestItem[];
  title: string;
  onSelect: (item: PendingRequestItem) => void;
  onClose: () => void;
  onNavigate: (item: PendingRequestItem) => void;
  refresh: () => void;
};

export function RequestPreview(props: PreviewProps) {
  return <RequestDialog onClose={props.onClose}>
    {close => <RequestPreviewPanel {...props} onClose={close} />}
  </RequestDialog>;
}

export function RequestPreviewPanel({ workspaceId, item, items, title, onSelect, onClose, onNavigate, refresh, onBack }:
  PreviewProps & { onBack?: () => void }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const dismiss = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [result, setResult] = useState<Result>();
  const [attempt, setAttempt] = useState(0);
  const [direction, setDirection] = useState(0);
  const href = requestHref(item);
  const draft = useRequestDraft(workspaceId, item);
  const field = draft === "both" ? undefined : draft ?? undefined;
  const hints = {
    reason: zh ? "原因只随决定留档，不会发给 AI。" : "Your reason stays in the decision record. The AI won’t receive it.",
    correction: zh ? "发送后会拒绝原操作，并把修改要求发给 AI。" : "Sending declines the action and tells the AI what to change.",
  };
  const position = items.findIndex(candidate => requestHref(candidate) === href);
  const missing = position < 0;
  const state = missing ? "gone" : result;
  const question = item.kind === "question";
  const Icon = question ? CircleHelp : ShieldQuestion;
  const label = question ? (zh ? "等你回答" : "Question for you") : (zh ? "等你确认" : "Action to review");
  const action = question ? (zh ? "去回答" : "Go to question") : (zh ? "查看操作" : "Review action");
  const hint = field === "reason" || field === "correction" ? hints[field]
    : !draft && !question ? (zh ? "请在原对话里核对操作细节，再决定是否允许。"
      : "Review the details in the original chat before you decide.") : undefined;
  const date = new Date(item.requested_at);

  useLayoutEffect(() => {
    if (missing) dismiss.current?.focus({ preventScroll: true });
  }, [missing]);
  useEffect(() => {
    if (missing) return;
    const client = createAlcuinClient({ baseUrl: API_URL, workspaceId });
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const data = await client.previewPendingRequest(item, signal);
        if (!controller.signal.aborted) setResult(data);
      } catch (error) {
        if (controller.signal.aborted) return;
        const code = error instanceof AlcuinApiError ? error.status : 0;
        if (code === 404) { setResult("gone"); refresh(); }
        else setResult([401, 403].includes(code) ? "unavailable" : "failed");
      }
    });
    return () => controller.abort();
  }, [workspaceId, item, attempt, missing, refresh]);

  function close() {
    pending.current?.abort();
    onClose();
  }

  function follow(event: { preventDefault(): void }, target?: typeof field) {
    close();
    visitRequest(event, workspaceId, item, target);
    onNavigate(item);
  }

  function move(delta: number) {
    if (items.length < (missing ? 1 : 2)) return;
    // Keep keyboard navigation inside the sheet when the focused link or retry button disappears.
    if (missing || document.activeElement?.matches("a, [data-retry]")) dismiss.current?.focus({ preventScroll: true });
    pending.current?.abort();
    setDirection(delta);
    setResult(undefined);
    onSelect(items[(position + delta + items.length) % items.length]);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (items.length < 2 || missing) return;
    event.preventDefault();
    event.stopPropagation();
    move(event.key === "ArrowLeft" ? -1 : 1);
  }

  return <div className={styles.panel} onKeyDown={navigate}>
      <header className={styles.header}>
        {onBack && <button type="button" className={styles.back} onClick={onBack} autoFocus
          aria-label={zh ? "返回列表" : "Back to list"}><ArrowLeft size={18} aria-hidden /></button>}
        <Icon data-kind={item.kind} size={17} aria-hidden />
        <span>{label}</span>
        {Number.isFinite(date.getTime()) && <time dateTime={item.requested_at}>{date.toLocaleString(zh ? "zh-CN" : "en-US", {
          month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
        })}</time>}
        <button ref={dismiss} type="button" aria-label={zh ? "关闭预览" : "Close preview"} onClick={close}><X size={18} aria-hidden /></button>
      </header>
      <div role="status" aria-live="polite" aria-atomic="true" className={styles.body} data-direction={direction}>
        {typeof state === "object" ? <>
          <PreviewText data={state} title={title} hint={hint} />
          {draft === "both" && <div className={styles.choices}>
            {(["reason", "correction"] as const).map(name => {
              const DraftIcon = name === "reason" ? NotebookPen : PencilLine;
              return <Link key={name} href={href} aria-label={resumeLabel(name, zh)}
                aria-describedby={name + "-draft-hint"} onNavigate={event => follow(event, name)}>
                <DraftIcon size={16} aria-hidden />
                <span>{resumeLabel(name, zh)}<small id={name + "-draft-hint"}>{hints[name]}</small></span>
                <ChevronRight size={16} aria-hidden />
              </Link>;
            })}
          </div>}
        </> :
          <div className={styles.notice}>
            {state === "gone" ? (zh ? "这条请求已移出待办列表。" : "This request is no longer on the list.")
              : state === "unavailable" ? (zh ? "暂时无法查看这条请求。" : "This request is unavailable.")
              : state === "failed" ? <>
                {zh ? "预览加载失败" : "Couldn’t load the preview"}
                <button type="button" data-retry="" onClick={() => {
                  dismiss.current?.focus({ preventScroll: true });
                  setResult(undefined);
                  setAttempt(value => value + 1);
                }}>
                  <RotateCw size={15} aria-hidden />{zh ? "重试" : "Retry"}
                </button>
              </> : <><LoaderCircle size={18} className={styles.spinner} aria-hidden />{zh ? "正在读取…" : "Loading…"}</>}
          </div>}
      </div>
      <footer className={styles.footer}>
        {missing && items.length > 0 && <button type="button" className={styles.remaining} onClick={() => move(1)}>
          {zh ? "预览下一条" : "Preview next request"}<ArrowRight size={15} aria-hidden />
        </button>}
        {items.length > 1 && !missing && <div className={styles.pager}>
          <button type="button" aria-label={zh ? "上一条待办" : "Previous request"} onClick={() => move(-1)}>
            <ChevronLeft size={17} aria-hidden />
          </button>
          <span>{position + 1} / {items.length}</span>
          <button type="button" aria-label={zh ? "下一条待办" : "Next request"} onClick={() => move(1)}>
            <ChevronRight size={17} aria-hidden />
          </button>
        </div>}
        {typeof state === "object" && <Link href={href} className={styles.visit} onNavigate={event => follow(event, field)}>
          {field ? resumeLabel(field, zh) : action}<ArrowRight size={15} aria-hidden />
        </Link>}
      </footer>
    </div>;
}
