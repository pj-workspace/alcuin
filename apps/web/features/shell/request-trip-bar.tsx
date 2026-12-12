"use client";

import type { PendingRequestIndex, Thread } from "@alcuin/contracts";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { composerDraftKey } from "@/features/studio/composer-draft-store";
import { useI18n } from "@/shared/lib/i18n";
import { useHasComposerDraft } from "./draft-thread-button";
import { nextRequest, originHref, readRequestOrigin, requestHref, type RequestOrigin, type VisitTarget } from "./request-trip";
import { threadTitleText } from "./thread-title-model";
import styles from "./request-trip-bar.module.css";

type Visit = { target: string; origin: RequestOrigin };
const bookmark = "alcuin:request-return:v1";

function remember(visit: Visit | null) {
  try {
    if (visit) sessionStorage.setItem(bookmark, JSON.stringify(visit));
    else sessionStorage.removeItem(bookmark);
  } catch { /* Navigation still works for the lifetime of this page. */ }
}

function draftKey(origin: RequestOrigin) {
  return composerDraftKey(origin.workspaceId, origin.agentId, origin.threadId);
}

export function useRequestTrip(href: string | null, workspaceId: string | undefined, threadId: string | null,
  agentId: string | undefined, explicitAssistant: boolean) {
  const arriving = useRef<Visit | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [restore, setRestore] = useState<RequestOrigin | null>(null);
  const current = visit && visit.target === href && visit.origin.workspaceId === workspaceId ? visit : null;

  useLayoutEffect(() => {
    if (!workspaceId || !href) return;
    const incoming = arriving.current;
    arriving.current = null;
    let origin = incoming?.target === href && incoming.origin.workspaceId === workspaceId ? incoming.origin : null;
    if (!origin) {
      try { origin = readRequestOrigin(sessionStorage.getItem(bookmark), workspaceId, href); } catch { /* Storage unavailable. */ }
    }
    const active = origin ? { target: href, origin } : null;
    setVisit(active);
    remember(active);
    setRestore(previous => previous?.workspaceId === workspaceId && originHref(previous) === href ? previous : null);
  }, [workspaceId, href]);

  const follow = useCallback((item: VisitTarget) => {
    if (!workspaceId || !href || window.location.pathname + window.location.search !== href) return;
    const target = requestHref(item);
    if (target === href) return;
    if (current) {
      arriving.current = { target, origin: current.origin };
      return;
    }
    if (!agentId || new URL(href, window.location.origin).searchParams.get("thread") !== (threadId ?? "new")) return;
    const origin: RequestOrigin = { workspaceId, threadId, agentId, explicitAssistant };
    const input = document.querySelector<HTMLTextAreaElement>("textarea[data-message-draft-key]");
    if (input?.dataset.messageDraftKey === draftKey(origin) && input.value.length) {
      origin.selection = { start: input.selectionStart, end: input.selectionEnd,
        direction: input.selectionDirection, length: input.value.length };
    }
    arriving.current = { origin, target };
  }, [agentId, current, explicitAssistant, href, threadId, workspaceId]);

  function dismiss() {
    arriving.current = null;
    setVisit(null);
    remember(null);
  }

  const returning = restore && restore.workspaceId === workspaceId && originHref(restore) === href
    && restore.threadId === threadId && restore.agentId === agentId ? restore : null;
  return {
    current, follow, dismiss,
    back() { if (current) setRestore(current.origin); },
    resume: returning ? {
      key: draftKey(returning), selection: returning.selection, done: () => setRestore(null),
    } : undefined,
  };
}

export function RequestTripBar({ trip, index, threads, visitingTask }: {
  trip: ReturnType<typeof useRequestTrip>; index: PendingRequestIndex | null; threads: Thread[]; visitingTask: boolean;
}) {
  const current = trip.current;
  const hasDraft = useHasComposerDraft(current ? draftKey(current.origin) : undefined);
  const { locale } = useI18n();
  if (!current) return null;
  const zh = locale === "zh";
  const next = visitingTask ? undefined : nextRequest(index?.items ?? [], current.target);
  function title(id: string | null) {
    const thread = threads.find(item => item.id === id);
    return thread ? threadTitleText(thread, locale) : "";
  }
  const previous = title(current.origin.threadId);
  const following = next ? title(next.thread_id) : "";
  const back = hasDraft ? (zh ? "返回草稿" : "Back to draft") : (zh ? "返回对话" : "Back to chat");
  const stay = zh ? "留在当前对话" : "Stay in this chat";
  const nextLabel = next?.kind === "approval" ? (zh ? "下一项确认" : "Next action") : (zh ? "下个问题" : "Next question");

  return <nav className={styles.trip} data-request-trip="" aria-label={visitingTask
    ? (zh ? "查看任务" : "Viewing task") : (zh ? "等你回应" : "Waiting for you")}>
    <Link data-return-to-chat="" href={originHref(current.origin)} replace scroll={false} onNavigate={trip.back}
      title={previous || back} aria-label={previous ? back + " · " + previous : back}>
      <ArrowLeft size={16} aria-hidden />{back}{previous && <span>{previous}</span>}
    </Link>
    {next && <Link key={next.request_id} data-next-request="" href={requestHref(next)} replace scroll={false}
      onNavigate={() => trip.follow(next)} title={following || nextLabel}
      aria-label={following ? nextLabel + " · " + following : nextLabel}>
      {following && <span>{following}</span>}{nextLabel}<ArrowRight size={16} aria-hidden />
    </Link>}
    <button type="button" onClick={trip.dismiss} title={stay} aria-label={stay}><X size={15} aria-hidden /></button>
  </nav>;
}
