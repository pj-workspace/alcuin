"use client";

import { Check, Download, FileCode2, FileText, LoaderCircle, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Task, TaskReportRequest } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { credentialValue } from "../shared/draft-credentials";
import { ReportStep, type ReportEntry } from "./task-report-preview";
import { ReportReceipts, useReportReceipts } from "./task-report-receipts";
import type { StepResult } from "./task-result-model";
import styles from "./task-report.module.css";

type Status = "idle" | "busy" | "started" | "invalid" | "changed" | "unavailable" | "error";

export function TaskReport({ task, replies }: { task: Task; replies: StepResult[] }) {
  const zh = useI18n().locale === "zh";
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const steps = replies.filter((item): item is ReportEntry => item.completedReply && !!item.runId);
  if (!steps.length) return null;
  const label = zh ? "导出结果" : "Export results";
  return <>
    <button ref={trigger} type="button" lang={zh ? "zh" : "en"} aria-label={label} title={label} className={styles.trigger}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(true)}>
      <Download size={16} aria-hidden/><span>{zh ? "导出" : "Export"}</span>
    </button>
    {open && <ReportDialog id={id} label={label} task={task} steps={steps} onClose={() => {
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }}/>}
  </>;
}

function ReportDialog({ task, steps, id, label, onClose }: {
  task: Task; steps: ReportEntry[]; id: string; label: string; onClose: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const closing = useRef(false);
  const [title, setTitle] = useState(zh ? "任务结果" : "Task results");
  const [format, setFormat] = useState<TaskReportRequest["format"]>("docx");
  const [expanded, setExpanded] = useState<string>();
  const [status, setStatus] = useState<Status>("idle");
  // A step that finishes after the dialog opens must not silently join the file.
  const [selected, setSelected] = useState(() => new Set(steps.map(step => step.runId)));
  const included = steps.filter(step => selected.has(step.runId));
  const receipts = useReportReceipts(task, steps, included, locale);
  const count = receipts.keys.length;
  const all = included.length === steps.length;
  const busy = status === "busy";
  const titleError = [...title.trim()].length > 100 ? (zh ? "标题最多 100 个字符。" : "Keep the title within 100 characters.")
    : credentialValue(title) ? (zh ? "请从标题中移除凭据信息。" : "Remove credentials from the title.")
    : /:\/\/|\[\[cite:|alcuin-citation:|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu.test(title)
      ? (zh ? "请使用纯文本标题，不含链接或特殊控制字符。" : "Use a plain title without links or control characters.")
      : null;
  const valid = title.trim() && !titleError && included.length > 0;
  const formatName = format === "docx" ? "Word" : "Markdown";

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    function leave() {
      request.current?.abort();
      node.close();
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("popstate", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("popstate", leave);
      leave();
    };
  }, []);

  function close() {
    const node = dialog.current;
    if (!node?.open || closing.current) return;
    closing.current = true;
    request.current?.abort();
    if (!node.getAnimations || matchMedia("(prefers-reduced-motion: reduce)").matches) { node.close(); return; }
    node.dataset.closing = "true";
    Promise.allSettled(node.getAnimations().map(animation => animation.finished)).then(() => node.close());
  }

  async function download() {
    if (!valid || request.current || closing.current) return;
    const controller = new AbortController();
    const href = window.location.href;
    request.current = controller;
    setStatus("busy");
    try {
      const { blob, filename } = await alcuinApi.downloadTaskReport(task.id, {
        title: title.trim(), format, locale, plan_id: task.plan.id,
        ...(count ? { receipt_keys: receipts.keys } : {}),
        steps: included.map(step => ({ step_id: step.id, run_id: step.runId })),
      }, AbortSignal.any([controller.signal, AbortSignal.timeout(60_000)]));
      if (controller.signal.aborted || !dialog.current?.open) return;
      if (window.location.href !== href) { close(); return; }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.download = filename;
      a.href = url;
      document.body.append(a);
      try { a.click(); } finally {
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setStatus("started");
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = error instanceof AlcuinApiError ? error.status : null;
      if (code === 409 || code === 404) {
        receipts.reset();
        setStatus(count ? "changed" : "unavailable");
      } else setStatus(code === 422 ? "invalid" : "error");
    } finally { if (request.current === controller) request.current = null; }
  }

  const error = status === "changed" ? (zh ? "已清除附加记录，请重新核对或仅导出结果。" : "Records cleared. Review them again or export results only.")
    : status === "unavailable" ? (zh ? "部分回复无法核对，请重新选择步骤。" : "Some replies couldn’t be verified. Review your selection.")
    : status === "invalid" ? (zh ? "请使用纯文本标题，或减少导出步骤后重试。" : "Try a plain title or select fewer steps.")
    : status === "error" ? (zh ? "暂时无法下载，请重试。" : "Couldn’t download. Please try again.") : null;

  return <dialog id={id} ref={dialog} className={styles.dialog} aria-labelledby={id + "-label"}
    onClose={e => { if (!e.currentTarget.open) onClose(); }}
    onKeyDown={e => { if (e.key === "Escape") e.stopPropagation(); }}
    onCancel={e => { e.preventDefault(); close(); }}
    onClick={e => {
      if (e.target !== e.currentTarget) return;
      const rect = e.currentTarget.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) close();
    }}>
    <header>
      <h2 id={id + "-label"}>{label}</h2>
      <button type="button" aria-label={zh ? "关闭" : "Close"} onClick={close}><X size={19} aria-hidden/></button>
    </header>
    <form onSubmit={e => { e.preventDefault(); void download(); }} onChange={() => setStatus("idle")}>
      <div className={styles.scroll}>
        <fieldset disabled={busy}>
          <label className={styles.title}>
            <span>{zh ? "文档标题" : "Document title"}</span>
            <input value={title} onChange={e => setTitle(e.target.value)} aria-invalid={!!titleError || undefined}
              aria-describedby={titleError ? id + "-error" : undefined}
              placeholder={zh ? "输入文档标题" : "Enter a document title"} autoComplete="off" />
          </label>
          {titleError && <small id={id + "-error"} role="alert">{titleError}</small>}
          <div role="radiogroup" aria-label={zh ? "文件格式" : "File format"} className={styles.formats}>
            {(["docx", "md"] as const).map(type => {
              const Icon = type === "docx" ? FileText : FileCode2;
              return <label key={type}>
                <input type="radio" name="format" checked={format === type} onChange={() => setFormat(type)} />
                <Icon size={17} aria-hidden/>{type === "docx" ? "Word" : "Markdown"}
              </label>;
            })}
          </div>
          <div className={styles.select}>
            <strong aria-live="polite" aria-atomic="true">{zh ? "已选步骤" : "Selected steps"} <span>{included.length} / {steps.length}</span></strong>
            {steps.length > 1 && <button type="button" onClick={() => {
              setSelected(new Set(all ? [] : steps.map(step => step.runId)));
              setStatus("idle");
            }}>{all ? (zh ? "取消全选" : "Deselect all") : (zh ? "全选" : "Select all")}</button>}
          </div>
          <ol className={styles.steps}>
            {steps.map(step => <ReportStep key={step.runId} zh={zh} step={step} threadId={task.thread_id}
              checked={selected.has(step.runId)} onSelect={() => setSelected(before => {
                const next = new Set(before);
                if (!next.delete(step.runId)) next.add(step.runId);
                return next;
              })}
              expanded={expanded === step.runId} onPreview={() => setExpanded(expanded === step.runId ? undefined : step.runId)} />)}
          </ol>
          {receipts.available && <ReportReceipts picker={receipts} zh={zh}/>}
        </fieldset>
      </div>
      <footer>
        <div className={styles.hint} aria-live="polite">
          {error ? <span role="alert">{error}</span>
            : status === "started" ? <span className={styles.success}><Check size={16} aria-hidden/>{zh ? "已开始下载" : "Download started"}</span>
            : !included.length ? (zh ? "请至少选择一个步骤。" : "Select at least one step.")
            : count ? (zh ? `含完整回复、引用来源及 ${count} 条附加记录。` : `Replies, sources and ${count} extra ${count === 1 ? "record" : "records"}.`)
            : (zh ? "仅含所选步骤的完整回复与引用来源。" : "Includes the selected replies and their cited sources.")}
        </div>
        <button type="submit" className={styles.save} disabled={!valid} aria-disabled={busy || !valid} aria-busy={busy}>
          {busy ? <LoaderCircle size={17} className={styles.spin} aria-hidden/> : <Download size={17} aria-hidden/>}
          {busy ? (zh ? "正在准备…" : "Preparing…") : (zh ? "下载 " : "Download ") + formatName}
        </button>
      </footer>
    </form>
  </dialog>;
}
