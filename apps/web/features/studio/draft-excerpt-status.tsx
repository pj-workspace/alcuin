"use client";

import { AlcuinApiError } from "@alcuin/sdk";
import { useEffect, useId } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import { composerDrafts, type DraftMessageReference } from "./composer-draft-store";
import styles from "./draft-excerpt-status.module.css";

export function DraftExcerptStatus({ item, draftKey, disabled, position }: {
  item: DraftMessageReference; draftKey: string; disabled: boolean; position: number;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const statusId = useId();
  useEffect(() => {
    if (item.snapshot || item.failure) return;
    const controller = new AbortController();
    const { signal } = controller;
    queueMicrotask(async () => {
      if (signal.aborted) return;
      try {
        const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
        const part = await alcuinApi.previewMessageReference(item.pointer, request);
        request.throwIfAborted();
        if (!signal.aborted) composerDrafts.resolveMessage(draftKey, item, part);
      } catch (error) {
        if (signal.aborted) return;
        const unavailable = error instanceof AlcuinApiError && [400, 403, 404, 410, 422].includes(error.status);
        composerDrafts.resolveMessage(draftKey, item, null, unavailable ? "unavailable" : "temporary");
      }
    });
    return () => controller.abort();
  }, [item, draftKey]);

  const { role, start, end } = item.pointer;
  const speaker = role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant");
  const count = end - start;
  const status = item.failure === "temporary" ? (zh ? "暂时无法加载消息片段" : "Couldn’t load excerpt right now")
    : item.failure === "unavailable" ? (zh ? "消息片段不可用" : "Excerpt unavailable")
    : (zh ? "正在加载消息片段…" : "Loading excerpt…");
  return <>
    <div className={styles.status} role="status" id={statusId} aria-atomic="true">
      <strong>{zh ? `片段 ${position} · ${speaker} · ${count} 字`
        : `Excerpt ${position} · ${speaker} · ${count} ${count === 1 ? "character" : "characters"}`}</strong>
      <span>{status}</span>
    </div>
    {item.failure && <button type="button" className={styles.retry} disabled={disabled} aria-describedby={statusId}
      onClick={() => composerDrafts.retryMessage(draftKey, item)}>{zh ? "重试" : "Retry"}</button>}
  </>;
}
