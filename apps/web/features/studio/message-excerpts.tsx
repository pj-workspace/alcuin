"use client";

import type { MessageReferencePart } from "@alcuin/contracts";
import Link from "next/link";
import { ChevronRight, X } from "lucide-react";
import { useEffect } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, messagePointerKey, type DraftMessageReference } from "./composer-draft-store";
import { messageReferenceHref, type MessageReturnLocation } from "./message-search-location";
import styles from "./message-excerpts.module.css";

export function MessageExcerpt({ part, returnTo }: { part: MessageReferencePart; returnTo?: MessageReturnLocation }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const speaker = part.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  const date = new Date(part.created_at);
  const language = zh ? "zh-CN" : "en-US";
  const today = date.toDateString() === new Date().toDateString();
  const shortTime = new Intl.DateTimeFormat(language, today ? { hour: "numeric", minute: "2-digit" } :
    { month: "short", day: "numeric" }).format(date);
  return <details className={styles.excerpt}>
    <summary>
      <ChevronRight className={styles.chevron} size={15} aria-hidden="true"/>
      <strong title={part.thread_title}>{part.thread_title}</strong>
      <small>{speaker} · <time dateTime={part.created_at} title={date.toLocaleString(language)}>{shortTime}</time></small>
      <span className={styles.preview}>{part.excerpt}</span>
    </summary>
    <blockquote>{part.excerpt}</blockquote>
    <Link scroll={false} href={messageReferenceHref(part, returnTo)}>{zh ? "查看原消息" : "Open original message"}</Link>
  </details>;
}

function DraftExcerpt({ item, draftKey, disabled }: {item: DraftMessageReference; draftKey: string; disabled: boolean}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  useEffect(() => {
    if (item.snapshot || item.failed) return;
    const controller = new AbortController();
    void alcuinApi.previewMessageReference(item.pointer, controller.signal).then(part => {
      if (!controller.signal.aborted) composerDrafts.resolveMessage(draftKey, item, part);
    }).catch(() => {
      if (!controller.signal.aborted) composerDrafts.resolveMessage(draftKey, item, null);
    });
    return () => controller.abort();
  }, [item, draftKey]);
  return <div className={styles.draft}>
    {item.snapshot ? <MessageExcerpt part={item.snapshot}/> : <span role="status">{item.failed ?
      (zh ? "无法加载消息片段" : "Excerpt unavailable") : (zh ? "正在加载消息片段…" : "Loading excerpt…")}</span>}
    {item.failed && <button type="button" disabled={disabled} onClick={() => composerDrafts.retryMessage(draftKey, item)}>{zh ? "重试" : "Retry"}</button>}
    <button type="button" className={styles.remove} disabled={disabled} aria-label={zh ? "移除片段" : "Remove excerpt"}
      title={zh ? "移除片段" : "Remove excerpt"} onClick={() => composerDrafts.removeMessages(draftKey, [item])}><X size={15} aria-hidden="true"/></button>
  </div>;
}

export function DraftExcerpts({ items, draftKey, disabled }: { items: DraftMessageReference[]; draftKey: string; disabled: boolean }) {
  const { locale } = useI18n();
  return <section className={styles.tray} aria-label={locale === "zh" ? "所选消息片段" : "Selected message excerpts"}>
    {items.map(item => <DraftExcerpt key={messagePointerKey(item.pointer)} item={item} draftKey={draftKey} disabled={disabled} />)}
  </section>;
}
