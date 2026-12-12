"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { Info } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { useReplyModelReceipt } from "./use-reply-model-receipt";
import { effortNames } from "./run-profile-model";
import styles from "./reply-model-details.module.css";

export function ReplyModelDetails({ threadId, runId, events }: {
  threadId: string; runId: string; events: ExecutionEvent[];
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "模型信息" : "Model details";
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { receipt, failed, retry } = useReplyModelReceipt(threadId, runId, events, open);
  const missing = zh ? "未记录" : "Not recorded";
  function dismiss() {
    setOpen(false);
    opener.current?.focus({ preventScroll: true });
  }
  return <>
    <button ref={opener} type="button" className={styles.action} aria-expanded={open} aria-controls={id}
      onClick={() => { if (failed) retry(); setOpen(!open); }} onKeyDown={event => {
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
        <dt>{zh ? "推理强度" : "Reasoning effort"}</dt><dd>{receipt.reasoningEffort ? effortNames[receipt.reasoningEffort][zh ? 1 : 0] : missing}</dd>
      </dl> : receipt ? <p>{receipt.kind === "preview"
        ? (zh ? "这条回复由本地预览生成，没有调用模型。" : "The local preview generated this reply without calling a model.")
        : receipt.kind === "tool" ? (zh ? "这条回复来自直接执行的工具，没有调用模型。" : "A tool produced this reply directly, without calling a model.")
        : receipt.kind === "approval" ? (zh ? "这条回复是操作确认回执。记录中没有模型输出。" : "This reply records an approval decision. No model output was recorded.")
        : (zh ? "这条回复没有可核实的模型记录。" : "No verified model information is available for this reply.")}</p>
        : failed ? <div role="alert">{zh ? "暂时无法读取模型记录。" : "Couldn’t load the model record."}
          <button type="button" onClick={() => { opener.current?.focus({ preventScroll: true }); retry(); }}>{zh ? "重试" : "Retry"}</button>
        </div> : <p role="status">{zh ? "正在读取模型记录…" : "Loading model details…"}</p>}
    </section>
  </>;
}
