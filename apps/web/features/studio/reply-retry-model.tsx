"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { ChevronLeft, ChevronRight, Repeat2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { useReplyModelReceipt } from "./use-reply-model-receipt";
import styles from "./reply-retry-model.module.css";

export function ReplyRetryModel({ threadId, runId, events }: { threadId: string; runId: string; events: ExecutionEvent[] }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "换个模型回答" : "Try another model";
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { catalog: context, receipt, failed, retry } = useReplyModelReceipt(threadId, runId, events, open);
  const turn = context?.threadId === threadId && context.turns.find(turn => turn.runId === runId);
  const stage = context?.stage;
  if (!stage || !turn || turn.status !== "completed" || !turn.canReviseQuestion || !turn.input.trim() || !context.models.length) return null;
  const models = context.models.filter(model => receipt?.kind !== "provider" || model.model !== receipt.model ||
    (!!receipt.provider && model.provider !== receipt.provider));
  const unavailable = receipt?.kind === "tool" || receipt?.kind === "approval" || !models.length;
  if (!open && unavailable) return null;
  return <div data-retry={open ? "open" : "closed"}>
    <button type="button" ref={opener} className={styles.action} aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(!open)} onKeyDown={event => {
        if (open && event.key === "Escape") { event.stopPropagation(); setOpen(false); }
      }}>
      {open ? <ChevronLeft size={16} aria-hidden /> : <Repeat2 size={16} aria-hidden />}{title}
      {!open && <ChevronRight className={styles.arrow} size={15} aria-hidden />}
    </button>
    {open && <div id={id} role="group" aria-label={title} className={styles.panel} onKeyDown={event => {
      if (event.key === "Escape") { event.stopPropagation(); setOpen(false); opener.current?.focus(); }
    }}>
      {!receipt ? <p role="status">{failed ? (zh ? "无法读取原模型。" : "Couldn’t load the original model.")
        : (zh ? "正在读取原模型…" : "Loading the original model…")}{failed && <button type="button" onClick={retry}>{zh ? "重试" : "Retry"}</button>}</p> :
        unavailable ? <p role="status">{zh ? "此回复暂无可选的其他模型。" : "No alternative models are available for this reply."}</p> : <>
          <p>{receipt.kind === "unrecorded" || (receipt.kind === "provider" && !receipt.model)
            ? (zh ? "原模型未记录。选择模型后可编辑原问题。" : "Original model unrecorded. Choose a model to edit your question.")
            : (zh ? "选好模型后，可修改问题再发送。" : "Review the question before sending.")}</p>
          <div className={styles.choices}>{models.map(model => <button key={model.id} type="button"
            onClick={() => stage(runId, turn.input, model)}>
            {model.label}
          </button>)}</div>
        </>}
    </div>}
  </div>;
}
