"use client";

import { useId } from "react";
import styles from "./followup-interrupt.module.css";

type FollowupInterruptProps = {
  busy: boolean;
  canSend: boolean;
  onInterrupt: () => void;
  zh: boolean;
};

export function FollowupInterrupt({ busy, canSend, onInterrupt, zh }: FollowupInterruptProps) {
  const descriptionId = useId();
  const open = canSend || busy;

  return (
    <div className={styles.panel} data-open={open} aria-hidden={!open} inert={!open}>
      <div className={styles.clip}>
        <div className={styles.row}>
          <span id={descriptionId} className={styles.copy}>{zh ? "下一条消息仍是草稿" : "Your next message is a draft"}</span>
          <button type="button" className={styles.action} aria-describedby={descriptionId} aria-busy={busy} disabled={!canSend || busy} onClick={onInterrupt}>
            {busy ? (zh ? "等待停止确认…" : "Waiting for stop…") : (zh ? "停止并发送" : "Stop and send")}
          </button>
        </div>
      </div>
    </div>
  );
}
