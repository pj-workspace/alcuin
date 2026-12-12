"use client";

import { Clock3, ClockArrowUp, X } from "lucide-react";
import { useId } from "react";
import styles from "./followup-interrupt.module.css";

type FollowupInterruptProps = {
  busy: boolean;
  canSend: boolean;
  queued: boolean;
  onQueue: () => void;
  onCancelQueue: () => void;
  onInterrupt: () => void;
  zh: boolean;
};

export function FollowupInterrupt({
  busy, canSend, queued, onQueue, onCancelQueue, onInterrupt, zh,
}: FollowupInterruptProps) {
  const descriptionId = useId();
  const open = canSend || queued || busy;
  const cancel = zh ? "取消自动发送" : "Cancel auto-send";

  return (
    <div className={styles.panel} data-open={open} aria-hidden={!open} inert={!open}>
      <div className={styles.clip}>
        <div className={styles.row} data-queued={queued}>
          <div id={descriptionId} className={styles.copy} role="status" aria-atomic="true">
            {queued ? <>
              <Clock3 size={16} aria-hidden />
              <span>
                <strong>{zh ? "本条回复完成后自动发送" : "Will send when this reply finishes"}</strong>
                {zh ? "编辑草稿或离开对话即取消" : "Editing or leaving this chat cancels it."}
              </span>
            </> : (zh ? "下一条消息仍是草稿" : "Your next message is a draft")}
          </div>
          <div className={styles.actions}>
            {!busy && <button type="button" className={styles.action} data-primary={!queued}
              aria-describedby={descriptionId} disabled={!queued && !canSend} title={queued ? cancel : undefined}
              onClick={event => {
                // Reuse the focused button for cancellation, including on browsers that don't focus on click.
                event.currentTarget.focus({ preventScroll: true });
                if (queued) onCancelQueue();
                else onQueue();
              }}>
              {queued ? <X size={15} aria-hidden /> : <ClockArrowUp size={15} aria-hidden />}
              <span>{queued ? cancel : (zh ? "回复后发送" : "Send after reply")}</span>
            </button>}
            {!queued && <button type="button" className={styles.action} aria-describedby={descriptionId}
              aria-busy={busy} disabled={!canSend || busy} onClick={onInterrupt}>
              {busy ? (zh ? "等待停止确认…" : "Waiting for stop…") : (zh ? "停止并发送" : "Stop and send")}
            </button>}
          </div>
        </div>
      </div>
    </div>
  );
}
