"use client";

import { useState } from "react";
import type { ConversationTurn } from "./thread-session-reducer";
import styles from "./studio-entry.module.css";

/** Mounted when the reader leaves the tail. Announce transitions, never individual tokens. */
export function LatestReplyUpdate({ id, turn, zh }: { id: string; turn: ConversationTurn; zh: boolean }) {
  const [departure] = useState(() => ({
    length: turn.assistantText.length,
    live: turn.status === "queued" || turn.status === "running" || turn.status === "submitting",
  }));
  let label = "";
  if (departure.live && turn.status === "completed") label = zh ? "回复已完成" : "Reply ready";
  else if (turn.assistantText.length > departure.length) label = zh ? "有新内容" : "New text";
  return <span id={id} role="status" aria-atomic="true" className={styles.latestUpdate}>{label}</span>;
}
