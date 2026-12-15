"use client";

import type { MessageSearchHit } from "@alcuin/contracts";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { captureChatPosition, messageReferenceHref, rememberMessageMatch, type ReadingPosition } from "../studio/message-search-location";
import type { SearchScope } from "./workspace-search";

type SearchPanel = {
  workspaceId?: string;
  originHref: string;
  launcher: HTMLElement | null;
  fromFind: boolean;
  draftKey: string | null;
  threadId: string | null;
  scope: SearchScope;
  position?: ReadingPosition;
  query?: string;
  selectedKey?: string;
  savedDepth?: number;
  pickSaved?: boolean;
};
type SearchVisit = { panel: SearchPanel; target: string };

export function useChatSearch(workspaceId: string | undefined, currentThreadId: string | null, studioHref: string | null, draftKey: string | null) {
  const router = useRouter();
  const [panel, setPanel] = useState<SearchPanel | null>(null);
  const [visit, setVisit] = useState<SearchVisit | null>(null);
  const [restore, setRestore] = useState<{ position: ReadingPosition; href: string }>();
  const open = useCallback((scope: SearchScope = "workspace", pickSaved = false) => {
    const { pathname, search } = window.location;
    const threadId = pathname === "/studio" && new URLSearchParams(search).get("thread") === currentThreadId ? currentThreadId : null;
    if (scope === "thread" && (!workspaceId || !threadId)) return;
    setVisit(null);
    setRestore(undefined);
    const launcher = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPanel({ draftKey, launcher, fromFind: launcher?.hasAttribute("data-find-in-chat") ?? false, originHref: pathname + search,
      workspaceId, threadId, scope, pickSaved, position: captureChatPosition(threadId) });
  }, [currentThreadId, workspaceId, draftKey]);
  const close = useCallback(() => setPanel(null), []);

  useEffect(() => {
    const show = () => open("saved");
    window.addEventListener("alcuin:open-saved-passages", show);
    return () => window.removeEventListener("alcuin:open-saved-passages", show);
  }, [open]);

  const follow = useCallback((hit: MessageSearchHit, query: string, scope: SearchScope, selectedKey: string, savedDepth?: number) => {
    if (!panel || panel.workspaceId !== workspaceId || window.location.pathname + window.location.search !== panel.originHref) return;
    const target = scope === "saved" ? messageReferenceHref(hit)
      : "/studio?" + new URLSearchParams({ thread: hit.thread_id, run: hit.run_id, speaker: hit.role });
    setRestore(undefined);
    if (panel.originHref.startsWith("/studio?")) setVisit({ panel: { ...panel, scope, query, selectedKey, savedDepth, pickSaved: false }, target });
    rememberMessageMatch(hit, scope === "saved" ? "" : query);
    if (window.location.pathname + window.location.search === target) {
      window.dispatchEvent(new Event("alcuin:reveal-message"));
    } else router.push(target, { scroll: false });
  }, [panel, workspaceId, router]);

  const back = useCallback(() => {
    if (!visit || visit.panel.workspaceId !== workspaceId || window.location.pathname + window.location.search !== visit.target) return;
    setPanel(visit.panel);
    setRestore(visit.panel.position ? { position: visit.panel.position, href: visit.panel.originHref } : undefined);
    setVisit(null);
    if (visit.target !== visit.panel.originHref) router.replace(visit.panel.originHref, { scroll: false });
  }, [visit, workspaceId, router]);

  useEffect(() => {
    if (visit && (workspaceId !== visit.panel.workspaceId || (studioHref !== visit.target && studioHref !== visit.panel.originHref))) setVisit(null);
  }, [studioHref, visit, workspaceId]);

  // Wait for the original conversation before exposing excerpt actions in its draft.
  const visible = panel && (!panel.originHref.startsWith("/studio") || studioHref === panel.originHref) && (!panel.selectedKey || (panel.originHref === studioHref && panel.threadId === currentThreadId))
    && (!panel.workspaceId || panel.workspaceId === workspaceId);
  const backToResults = visit?.target === studioHref && visit?.panel.workspaceId === workspaceId ? back : undefined;
  const position = restore && restore.position.threadId === currentThreadId && restore.href === studioHref ? restore.position : undefined;
  const restored = useCallback(() => setRestore(undefined), []);
  return { panel: visible ? panel : null, open, close, follow, backToResults, position, restored };
}
