"use client";

import type { Task, TaskReportReceipt } from "@alcuin/contracts";
import { Check, ChevronDown, History, LoaderCircle, RotateCw } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import type { ReportEntry } from "./task-report-preview";
import { resultDecisionGroups } from "./task-result-model";
import styles from "./task-report.module.css";

const limit = 128;
const statuses = {
  answered: ["已回答", "Answered"],
  skipped: ["已跳过", "Skipped"],
  approved: ["已允许，执行结果未确认", "Approved, execution outcome unconfirmed"],
  denied: ["已拒绝", "Denied"],
  succeeded: ["已允许，执行成功", "Allowed, action succeeded"],
  failed: ["已允许，执行失败", "Allowed, action failed"],
} satisfies Record<TaskReportReceipt["status"], string[]>;

function receiptScope(task: Task, steps: ReportEntry[], locale: "en" | "zh") {
  const groups = resultDecisionGroups(task, steps, locale);
  // A retry or a newly confirmed outcome invalidates the previous preview.
  // Never use the local decision details as the text to export.
  const revision = locale + JSON.stringify(groups.map(({ step, entries }) => [
    step.id, step.attemptId, step.runId, entries.map(entry => entry.kind === "question"
      ? [entry.kind, entry.id, entry.at, entry.skipped, entry.question, entry.answer]
      : [entry.kind, entry.id, entry.at, entry.decision, entry.outcome, entry.title]),
  ]));
  return { revision, runs: new Set(groups.map(group => group.step.runId)) };
}

export function useReportReceipts(task: Task, steps: ReportEntry[], included: ReportEntry[], locale: "en" | "zh") {
  const { revision, runs } = useMemo(() => receiptScope(task, steps, locale), [task, steps, locale]);
  const [source, setSource] = useState(revision);
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<TaskReportReceipt[] | "error" | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const allowed = new Map(included.filter(step => runs.has(step.runId)).map(step => [step.runId, step]));
  const hasSteps = !!allowed.size;
  const { id, plan: { id: planId } } = task;

  function reset() {
    setOpen(false);
    setRecords(null);
    setSelected([]);
  }
  if (source !== revision) {
    setSource(revision);
    reset();
  }

  useEffect(() => {
    if (!open || !hasSteps || records !== null) return;
    const request = new AbortController();
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
    void alcuinApi.getTaskReportReceipts(id, planId, signal, locale).then(rows => {
      if (!request.signal.aborted) setRecords(rows);
    }).catch(() => {
      if (!request.signal.aborted) setRecords("error");
    });
    return () => request.abort();
  }, [id, planId, open, records, locale, hasSteps]);

  const rows = Array.isArray(records) ? records.flatMap(record => {
    const step = allowed.get(record.run_id);
    return step && step.id === record.step_id ? [{ record, step }] : [];
  }) : [];
  const keys = [...new Set(rows.map(row => row.record.key).filter(key => selected.includes(key)))];
  // Prune even while folded. Selecting the step again must not restore consent.
  if (source === revision && keys.length !== selected.length) setSelected(keys);

  function toggle(key: string) {
    setSelected(before => before.includes(key) ? before.filter(item => item !== key)
      : before.length < limit ? [...before, key] : before);
  }
  return { available: !!runs.size, open, setOpen, records, rows, keys, toggle, reset,
    hasSteps, retry: () => setRecords(null) };
}

function ReceiptTime({ at }: { at: string | null }) {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  return <time dateTime={at}>{new Date(at).toISOString().slice(0, 19).replace("T", " ")} UTC</time>;
}

export function ReportReceipts({ picker, zh }: { picker: ReturnType<typeof useReportReceipts>; zh: boolean }) {
  const { open, setOpen, rows, records, keys, hasSteps } = picker;
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const title = zh ? "回答与决定" : "Answers and decisions";
  const full = keys.length >= limit;

  function fold() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
    trigger.current?.scrollIntoView({ block: "nearest" });
  }

  // The disclosure can sit at the bottom of a long list of steps.
  useLayoutEffect(() => {
    if (!open) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => {
      if (trigger.current === document.activeElement) {
        trigger.current?.scrollIntoView({ block: "start", behavior: reduce ? "instant" : "smooth" });
      }
    }, reduce ? 0 : 190);
    return () => window.clearTimeout(timer);
  }, [open, records]);

  return <section className={styles.receipts} onKeyDown={event => {
    if (open && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      fold();
    }
  }}>
    <button ref={trigger} data-report-receipts="" type="button" className={styles.toggle}
      aria-label={title} aria-expanded={open} aria-controls={id} aria-describedby={id + "-count"}
      onClick={event => {
        if (open) return fold();
        event.currentTarget.focus({ preventScroll: true });
        setOpen(true);
      }}>
      <History size={16} aria-hidden/>{title}
      <span id={id + "-count"}>{keys.length ? (zh ? `已选 ${keys.length} 条` : `${keys.length} selected`) : (zh ? "可选" : "Optional")}</span>
      <ChevronDown size={15} aria-hidden/>
    </button>
    <div id={id} className={styles.preview} inert={!open} aria-hidden={!open}>
      <div>
        {!hasSteps ? <div className={styles.loading} role="status">{zh ? "请先选择有回答或决定的步骤。" : "Select a step with answers or decisions first."}</div>
          : records === null ? open && <div className={styles.loading} role="status"><LoaderCircle size={15} className={styles.spin} aria-hidden/>
            {zh ? "正在读取可附加的记录…" : "Loading available records…"}
          </div>
          : records === "error" ? <div className={styles.loading} role="alert">
            {zh ? "暂时无法读取记录，仍可仅导出结果。" : "Couldn’t load records. You can still export results alone."}
            <button type="button" onClick={() => { trigger.current?.focus(); picker.retry(); }}>
              <RotateCw size={15} aria-hidden/>{zh ? "重试" : "Retry"}
            </button>
          </div>
          : !rows.length ? <div className={styles.loading} role="status">{zh ? "所选步骤暂无可附加的记录。" : "No records available for these steps."}</div>
          : <>
            <div className={styles.note} role="status">{full
              ? (zh ? "已选满 128 条，请先取消部分勾选。" : "128 selected. Deselect a record to add another.")
              : (zh ? "仅附上勾选的记录。分享前请核对下方内容。" : "Only checked records are included. Review the text before sharing.")}</div>
            {rows.map(({ step, record }) => {
              const checked = keys.includes(record.key);
              const number = step.ordinal + 1;
              return <label className={styles.receipt} data-report-receipt={record.key} key={record.key}>
                <span className={styles.box}>
                  <input type="checkbox" checked={checked} disabled={full && !checked} onChange={() => picker.toggle(record.key)}/>
                  <Check size={13} strokeWidth={2.6} aria-hidden/>
                </span>
                <span className={styles.details}>
                  <span className={styles.owner}>{zh ? `第 ${number} 步` : `Step ${number}`} · <bdi>{step.title}</bdi></span>
                  <span className={styles.meta}>
                    <span data-status={record.status}>{statuses[record.status][zh ? 0 : 1]}</span>
                    <ReceiptTime at={record.at}/>
                  </span>
                  <span dir="auto">{record.prompt}</span>
                  {record.answer && <span className={styles.answer} dir="auto">{record.answer}</span>}
                </span>
              </label>;
            })}
          </>}
      </div>
    </div>
  </section>;
}
