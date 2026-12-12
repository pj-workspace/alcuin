"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { replyModelReceipt } from "./reply-model-receipt";
import type { ComposerModel } from "./run-profile-model";
import { boundedRunSnapshot } from "./run-snapshot-guard";
import type { ConversationTurn } from "./thread-session-reducer";

export const ReplyModelsContext = createContext<{
  workspaceId: string;
  threadId: string;
  turns: ConversationTurn[];
  models: ComposerModel[];
  stage: ((runId: string, text: string, model: ComposerModel) => void) | null;
} | null>(null);

type Receipt = ReturnType<typeof replyModelReceipt>;

// Older turns carry excerpts and citations, but may omit the model events.
export function useReplyModelReceipt(threadId: string, runId: string, events: ExecutionEvent[], enabled: boolean) {
  const catalog = useContext(ReplyModelsContext);
  const workspaceId = catalog?.workspaceId;
  const local = useMemo(() => replyModelReceipt(runId, events), [runId, events]);
  const [loaded, setLoaded] = useState<{ workspaceId?: string; threadId: string; runId: string; receipt: Receipt | null } | null>(null);
  const current = loaded?.threadId === threadId && loaded.workspaceId === workspaceId && loaded.runId === runId ? loaded : null;
  const receipt = local.kind === "unrecorded" ? current?.receipt ?? null : local;
  const failed = !!current && !receipt;
  useEffect(() => {
    if (!enabled || receipt || failed) return;
    const controller = new AbortController();
    boundedRunSnapshot(timeout => alcuinApi.getRun(runId, AbortSignal.any([controller.signal, timeout]))).then(run => {
      if (controller.signal.aborted) return;
      if (run.id !== runId || run.thread_id !== threadId || (workspaceId && run.workspace_id !== workspaceId)) throw new Error("Unexpected reply receipt");
      setLoaded({ workspaceId, threadId, runId, receipt: replyModelReceipt(runId, run.events) });
    }).catch(() => {
      if (!controller.signal.aborted) setLoaded({ workspaceId, threadId, runId, receipt: null });
    });
    return () => controller.abort();
  }, [enabled, failed, receipt, runId, threadId, workspaceId]);
  return { catalog, receipt, failed, retry: () => setLoaded(null) };
}
