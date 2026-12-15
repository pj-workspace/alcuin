"use client";

import { useEffect, useMemo, useState } from "react";
import { alcuinApi, WORKSPACE_ID } from "@/shared/lib/api";
import { boundedRunSnapshot } from "../run-snapshot-guard";
import type { ConversationTurn } from "../thread-session-reducer";
import { activityRequest, snapshotEvents } from "./activity-snapshot";

export function useActivityTurn(turn: ConversationTurn, workspaceId: string, threadId: string) {
  const { runId, status, events } = turn;
  const request = useMemo(() => activityRequest({ runId, status, events }, workspaceId, threadId),
    [runId, status, events, workspaceId, threadId]);
  const [result, setResult] = useState<{ request: typeof request; events: ReturnType<typeof snapshotEvents> } | null>(null);
  const current = result?.request === request ? result : null;
  const loading = !!request && !current && workspaceId === WORKSPACE_ID;
  useEffect(() => {
    if (!request || !loading) return;
    const controller = new AbortController();
    // Skip a transient mount if the user has already switched to another turn.
    queueMicrotask(async () => {
      if (controller.signal.aborted) return;
      try {
        const run = await boundedRunSnapshot(timeout =>
          alcuinApi.getRun(request.runId, AbortSignal.any([controller.signal, timeout])));
        if (!controller.signal.aborted) setResult({ request, events: snapshotEvents(request, run) });
      } catch {
        if (!controller.signal.aborted) setResult({ request, events: null });
      }
    });
    return () => controller.abort();
  }, [request, loading]);

  const snapshot = useMemo(() => current?.events ? { ...turn, events: current.events } : turn, [current, turn]);
  return {
    turn: snapshot,
    loading,
    failed: !!request && !loading && !current?.events,
    retry: () => setResult(null),
  };
}
