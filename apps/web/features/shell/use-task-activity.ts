"use client";

import type { TaskActivityPage, TaskActivityScope } from "@alcuin/contracts";
import { AlcuinApiError, createAlcuinClient } from "@alcuin/sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API_URL } from "@/shared/lib/api";

type View = TaskActivityScope | null;
type Listing = TaskActivityPage & { scope: TaskActivityScope; first: string; paged: boolean };
type FetchKind = "initial" | "refresh" | "poll" | "more";

// Key the caller to its workspace. A closed sidebar entry only needs a count,
// and scrolling back through older work should never reorder the list under a finger.
export function useTaskActivity(workspaceId: string, view: View, currentTaskStatus?: string) {
  const client = useMemo(() => createAlcuinClient({ baseUrl: API_URL, workspaceId }), [workspaceId]);
  const [count, setCount] = useState(0);
  const [page, setPage] = useState<Listing>();
  const [busy, setBusy] = useState<FetchKind>();
  const [failure, setFailure] = useState<"more" | "refresh">();
  const [hasUpdates, setHasUpdates] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const listing = useRef<Listing | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);

  const load = useCallback(async (kind: FetchKind) => {
    const previous = listing.current;
    const cursor = kind === "more" ? previous?.next_cursor : null;
    if ((kind === "more" && !cursor) || (kind === "poll" && pending.current)) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    if (kind !== "poll") setBusy(kind);
    try {
      const response = await client.listTaskActivity({
        scope: view ?? "open", limit: view ? 20 : 1, cursor: cursor ?? undefined, signal,
      });
      signal.throwIfAborted();
      setCount(response.open_count);
      if (!view) return;
      const first = JSON.stringify(response.items.map(item => [item.task_id, item.updated_at, item.status, item.completed_steps]));
      if (kind === "poll" && previous) {
        const body = list.current;
        const focused = body?.contains(document.activeElement);
        const moved = response.items.some((item, index) => item.task_id !== previous.items[index]?.task_id)
          || response.items.length !== previous.items.length;
        if (previous.paged || (moved && (focused || (body?.scrollTop ?? 0) > 0))) {
          setHasUpdates(previous.first !== first);
          return;
        }
      }
      const more = Boolean(cursor && previous);
      const ids = new Set(previous?.items.map(item => item.task_id));
      const next: Listing = {
        ...response, scope: view, paged: more, first: more && previous ? previous.first : first,
        items: more && previous ? [...previous.items, ...response.items.filter(item => !ids.has(item.task_id))] : response.items,
      };
      listing.current = next;
      setPage(next);
      setFailure(undefined);
      if (!more) setHasUpdates(false);
      if (kind === "refresh") list.current?.scrollTo(0, 0);
    } catch (error) {
      if (controller.signal.aborted) return;
      const denied = error instanceof AlcuinApiError && [401, 403].includes(error.status);
      if (denied || !view) setCount(0);
      if (denied) {
        listing.current = undefined;
        setPage(undefined);
        setHasUpdates(false);
      }
      setFailure(!denied && kind === "more" ? "more" : "refresh");
    } finally {
      if (controller === pending.current) {
        pending.current = null;
        setBusy(undefined);
      }
    }
  }, [client, view]);

  const badgeStatus = view ? undefined : currentTaskStatus;
  useEffect(() => {
    listing.current = undefined;
    setPage(undefined);
    setFailure(undefined);
    setHasUpdates(false);
    const timer = window.setTimeout(() => { if (!document.hidden) void load("initial"); }, view ? 0 : 150);
    return () => {
      window.clearTimeout(timer);
      pending.current?.abort();
      pending.current = null;
    };
  }, [load, view, badgeStatus]);

  useEffect(() => {
    const poll = () => {
      if (!document.hidden) void load("poll");
    };
    const timer = window.setInterval(poll, view ? 5_000 : count ? 12_000 : 45_000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("online", poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("online", poll);
    };
  }, [load, view, count]);

  return { count, list, page: page?.scope === view ? page : undefined, busy, hasUpdates, failure, load };
}
