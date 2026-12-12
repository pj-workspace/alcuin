"use client";

import type { Agent, StudioAssistant, Thread } from "@alcuin/contracts";
import { useEffect, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { boundedRunSnapshot } from "./run-snapshot-guard";

type Assistant = StudioAssistant & Partial<Pick<Agent, "current_version_id">>;
type Binding = Pick<Agent["definition"]["model"], "provider" | "model">;

// Existing chats keep the model binding they started with. Only read a separate
// record when the current assistant no longer describes this conversation.
export function useConversationModel(agent?: Assistant, thread?: Thread | null) {
  const versionId = thread && agent?.current_version_id && thread.agent_id === agent.id &&
    thread.workspace_id === agent.workspace_id && thread.agent_version_id !== agent.current_version_id
    ? thread.agent_version_id : null;
  const agentId = agent?.id;
  const workspace = agent?.workspace_id;
  const scope = versionId ? JSON.stringify([workspace, agentId, versionId]) : null;
  const [saved, setSaved] = useState<{ scope: string; model: Binding | null } | null>(null);
  const record = saved?.scope === scope ? saved : null;

  useEffect(() => {
    if (!scope || !agentId || !versionId || record) return;
    const controller = new AbortController();
    boundedRunSnapshot(timeout => alcuinApi.getAgentVersion(agentId, versionId, AbortSignal.any([controller.signal, timeout]))).then(version => {
      if (controller.signal.aborted) return;
      const { provider, model } = version.definition.model;
      if (version.workspace_id !== workspace || version.agent_id !== agentId || version.id !== versionId ||
        !provider || !model) throw new Error("Unexpected conversation model");
      setSaved({ scope, model: { provider, model } });
    }).catch(() => { if (!controller.signal.aborted) setSaved({ scope, model: null }); });
    return () => controller.abort();
  }, [scope, workspace, agentId, versionId, record]);

  return {
    binding: scope ? record?.model : agent?.definition.model,
    pending: Boolean(scope && !record),
    failed: record?.model === null,
    retry: () => setSaved(null),
  };
}
