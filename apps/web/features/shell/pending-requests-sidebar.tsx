"use client";

import type { PendingRequestIndex, PendingRequestItem, Thread } from "@alcuin/contracts";
import { ChevronDown, CircleHelp, Eye, Inbox, PencilLine, ShieldQuestion } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { threadTitleText } from "./thread-title-model";
import { requestHref } from "./request-trip";
import { resumeLabel, useRequestDraft, visitRequest } from "./request-draft";
import { RequestPreview } from "./request-preview";
import { RequestInbox } from "./request-inbox";
import type { InboxPosition } from "./request-inbox-model";
import styles from "./pending-requests-sidebar.module.css";

export function PendingRequestsSidebar({ workspaceId, index, threads, onNavigate, refresh }: {
  workspaceId?: string;
  index: PendingRequestIndex | null;
  threads: Thread[];
  onNavigate: (item: PendingRequestItem, position?: InboxPosition) => void;
  refresh: () => void;
}) {
  if (!workspaceId || !index?.items) return null;
  return <PendingList key={workspaceId} workspaceId={workspaceId} index={index} threads={threads}
    onNavigate={onNavigate} refresh={refresh} />;
}

function PendingList({ workspaceId, index, threads, onNavigate, refresh }: {
  workspaceId: string;
  index: PendingRequestIndex;
  threads: Thread[];
  onNavigate: (item: PendingRequestItem, position?: InboxPosition) => void;
  refresh: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const name = zh ? "等你回应" : "Waiting for you";
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<PendingRequestItem>();
  const id = useId();
  const items = index.items.slice(0, 5);
  const titleOf = (item: PendingRequestItem) => {
    const thread = threads.find(candidate => candidate.id === item.thread_id);
    return thread ? threadTitleText(thread, locale) : (zh ? "会话" : "Conversation");
  };

  return <>
    {items.length > 0 && <div className={styles.section}>
      <button type="button" className={styles.toggle} aria-controls={id} aria-expanded={open}
        onClick={() => setOpen(value => !value)}>
        <Inbox size={16} aria-hidden />{name}<span className={styles.count} key={index.total}>{index.total}</span>
        <ChevronDown className={styles.chevron} size={14} aria-hidden />
      </button>
      <div id={id} className={styles.panel} data-open={open} inert={!open}>
        <div className={styles.clip}>
          <ul className={styles.list}>
            {items.map(item => <PendingRow key={requestHref(item)} item={item} title={titleOf(item)}
              workspaceId={workspaceId} onNavigate={onNavigate} onPreview={setSelected} />)}
          </ul>
          {index.total > 1 && <button type="button" className={styles.all} aria-haspopup="dialog"
            onClick={event => { event.currentTarget.focus({ preventScroll: true }); setAll(true); }}>
            {zh ? "查看全部" : "View all"}
          </button>}
        </div>
      </div>
    </div>}
    {all && <RequestInbox workspaceId={workspaceId} index={index} threads={threads} onNavigate={onNavigate}
      onClose={() => setAll(false)} refresh={refresh} />}
    {selected && <RequestPreview workspaceId={workspaceId} item={selected} title={titleOf(selected)} items={items}
      onSelect={setSelected} onClose={() => setSelected(undefined)} onNavigate={onNavigate} refresh={refresh} />}
  </>;
}

function PendingRow({ workspaceId, item, title, onNavigate, onPreview }: {
  workspaceId: string;
  item: PendingRequestItem;
  title: string;
  onNavigate: (item: PendingRequestItem) => void;
  onPreview: (item: PendingRequestItem) => void;
}) {
  const zh = useI18n().locale === "zh";
  const draft = useRequestDraft(workspaceId, item);
  const question = item.kind === "question";
  const Icon = question ? CircleHelp : ShieldQuestion;
  const preview = question ? (zh ? "预览问题" : "Preview question") : (zh ? "预览操作" : "Preview action");
  const action = question ? (zh ? "回答问题" : "Answer a question") : (zh ? "查看待确认操作" : "Review an action");
  return <li className={styles.row}>
    <Link className={styles.item} href={requestHref(item)} aria-haspopup={draft === "both" ? "dialog" : undefined}
      onNavigate={event => {
        if (draft === "both") {
          event.preventDefault();
          onPreview(item);
          return;
        }
        visitRequest(event, workspaceId, item, draft ?? undefined);
        onNavigate(item);
      }}>
      <Icon size={16} aria-hidden data-kind={item.kind} />
      <span className={styles.title} title={title}>{title}</span>
      <span key={draft ?? "new"} className={styles.action} data-draft={!!draft}>
        {draft && <PencilLine size={12} aria-hidden />}
        {draft === "both" ? (zh ? "2 份草稿" : "2 drafts") : draft ? resumeLabel(draft, zh) : action}
      </span>
    </Link>
    <button type="button" className={styles.preview} title={preview} aria-haspopup="dialog"
      aria-label={preview + " · " + title} onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onPreview(item);
      }}><Eye size={16} aria-hidden /></button>
  </li>;
}
