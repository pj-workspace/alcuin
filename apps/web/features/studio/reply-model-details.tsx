"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { Info } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { replyModelReceipt } from "./reply-model-receipt";
import styles from "./reply-model-details.module.css";

const effortLabels = {
  none: ["Off", "关闭"], low: ["Low", "低"], medium: ["Medium", "中"], high: ["High", "高"],
  xhigh: ["Extra high", "超高"], max: ["Max", "最高"],
} as const;

type Receipt = ReturnType<typeof replyModelReceipt>;

export function ReplyModelDetails({ threadId, runId, events }: {
  threadId: string; runId: string; events: ExecutionEvent[];
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "模型信息" : "Model details";
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const local = useMemo(() => replyModelReceipt(runId, events), [runId, events]);
  const [loaded, setLoaded] = useState<Receipt | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open || local.kind !== "unrecorded" || loaded) return;
    const controller = new AbortController();
    alcuinApi.getRun(runId, controller.signal).then(snapshot => {
      if (controller.signal.aborted) return;
      if (snapshot.id !== runId || snapshot.thread_id !== threadId) throw new Error("Unexpected reply receipt");
      setLoaded(replyModelReceipt(runId, snapshot.events));
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [attempt, loaded, local.kind, open, runId, threadId]);
  const receipt = local.kind === "unrecorded" ? loaded : local;
  const missing = zh ? "未记录" : "Not recorded";
  function dismiss() {
    setOpen(false);
    opener.current?.focus({ preventScroll: true });
  }
  return <>
    <button ref={opener} type="button" className={styles.action} aria-expanded={open} aria-controls={id}
      onClick={() => { setFailed(false); setOpen(!open); }} onKeyDown={event => {
        if (open && event.key === "Escape") { event.stopPropagation(); dismiss(); }
      }}>
      <Info size={15} aria-hidden />{title}
    </button>
    <section id={id} className={styles.receipt} aria-label={title} hidden={!open} onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); dismiss(); }
    }}>
      {receipt?.kind === "provider" ? <dl>
        <dt>{zh ? "模型" : "Model"}</dt><dd>{receipt.model || missing}</dd>
        <dt>{zh ? "提供方" : "Provider"}</dt><dd>{receipt.provider || missing}</dd>
        <dt>{zh ? "推理强度" : "Reasoning effort"}</dt><dd>{receipt.reasoningEffort ? effortLabels[receipt.reasoningEffort][zh ? 1 : 0] : missing}</dd>
      </dl> : receipt ? <p>{receipt.kind === "preview"
        ? (zh ? "这条回复由本地预览生成，没有调用模型。" : "The local preview generated this reply without calling a model.")
        : receipt.kind === "tool" ? (zh ? "这条回复来自直接执行的工具，没有调用模型。" : "A tool produced this reply directly, without calling a model.")
        : receipt.kind === "approval" ? (zh ? "这条回复是操作确认回执。记录中没有模型输出。" : "This reply records an approval decision. No model output was recorded.")
        : (zh ? "这条回复没有可核实的模型记录。" : "No verified model information is available for this reply.")}</p>
        : failed ? <div role="alert">{zh ? "暂时无法读取模型记录。" : "Couldn’t load the model record."}
          <button type="button" onClick={() => { opener.current?.focus({ preventScroll: true }); setFailed(false); setAttempt(n => n + 1); }}>{zh ? "重试" : "Retry"}</button>
        </div> : <p role="status">{zh ? "正在读取模型记录…" : "Loading model details…"}</p>}
    </section>
  </>;
}
