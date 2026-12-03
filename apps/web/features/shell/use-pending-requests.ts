"use client";

import type { PendingRequestIndex } from "@alcuin/contracts";
import { AlcuinApiError, createAlcuinClient } from "@alcuin/sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { API_URL } from "@/shared/lib/api";

export function usePendingRequests(workspaceId?: string): { index: PendingRequestIndex | null; refresh: () => void } {
  const client = useMemo(() => workspaceId ? createAlcuinClient({ baseUrl: API_URL, workspaceId }) : null, [workspaceId]);
  const [snapshot, setSnapshot] = useState<{ workspaceId: string; index: PendingRequestIndex } | null>(null);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    if (!client || !workspaceId || document.hidden) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    // A workspace mount and its Studio transition can invalidate the same snapshot together.
    queueMicrotask(() => {
      if (controller.signal.aborted) return;
      void client.listPendingRequests(controller.signal).then(index => {
        if (!controller.signal.aborted) setSnapshot({ workspaceId, index });
      }).catch(error => {
        if (!controller.signal.aborted && error instanceof AlcuinApiError && [401, 403].includes(error.status)) {
          setSnapshot(null);
        }
      });
    });
  }, [client, workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    let timer: number | undefined;
    const syncVisibility = () => {
      window.clearInterval(timer);
      if (document.hidden) {
        request.current?.abort();
        return;
      }
      refresh();
      timer = window.setInterval(refresh, 30_000);
    };
    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("online", refresh);
      request.current?.abort();
    };
  }, [refresh, workspaceId]);

  return { index: snapshot && snapshot.workspaceId === workspaceId ? snapshot.index : null, refresh };
}
