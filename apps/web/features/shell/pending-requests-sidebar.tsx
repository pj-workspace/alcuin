"use client";

import type { PendingRequestIndex, Thread } from "@alcuin/contracts";
import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { threadTitleText } from "./thread-title-model";
import styles from "./pending-requests-sidebar.module.css";

export function PendingRequestsSidebar({ workspaceId, index, threads, onNavigate }: {
  workspaceId?: string;
  index: PendingRequestIndex | null;
  threads: Thread[];
  onNavigate: () => void;
}) {
  if (!index?.items?.length || index.total < 1) return null;
  return <PendingList key={workspaceId} index={index} threads={threads} onNavigate={onNavigate} />;
}

function PendingList({ index, threads, onNavigate }: {
  index: PendingRequestIndex;
  threads: Thread[];
  onNavigate: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const name = zh ? "等你回应" : "Waiting for you";
  const [open, setOpen] = useState(false);
  const id = useId();

  return <div className={styles.section}>
    <button type="button" className={styles.toggle} aria-controls={id} aria-expanded={open}
      onClick={() => setOpen(value => !value)}>
      {name}<span className={styles.count}>{index.total}</span><ChevronDown size={14} aria-hidden="true" />
    </button>
    <div id={id} className={styles.panel} data-open={open} inert={!open}>
      <div className={styles.clip}>
        <ul className={styles.list}>
          {index.items.slice(0, 5).map(item => {
            const thread = threads.find(candidate => candidate.id === item.thread_id);
            const title = thread ? threadTitleText(thread, locale) : (zh ? "会话" : "Conversation");
            const query = { thread: item.thread_id, run: item.run_id, [item.kind]: item.request_id,
              ...(item.task_id ? { task: item.task_id } : {}) };
            return <li key={JSON.stringify([item.run_id, item.kind, item.request_id])}>
              <Link className={styles.item} href={{ pathname: "/studio", query }} onNavigate={onNavigate}>
                <span className={styles.title} title={title}>{title}</span>
                <span className={styles.action}>{item.kind === "question"
                  ? (zh ? "回答问题" : "Answer a question")
                  : (zh ? "查看待确认操作" : "Review an action")}</span>
              </Link>
            </li>;
          })}
          {index.total > 5 && <li><Link href="/runs?filter=needs_attention" className={styles.all} onNavigate={onNavigate}>
            {zh ? "查看全部" : "View all"}
          </Link></li>}
        </ul>
      </div>
    </div>
  </div>;
}
