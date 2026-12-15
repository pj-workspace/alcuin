"use client";

import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from "react";
import type { Thread } from "@alcuin/contracts";

import { decodePlan, encodePlan } from "./plan-draft-codec";
import { planDraftKey, planDrafts, type PlanDraftSnapshot } from "./plan-draft-store";
import type { ProposalState } from "./use-task-proposal";

const serverSnapshot = () => planDrafts.read(null);

// One snapshot can be read by the header and the sidebar on every keystroke.
// Cache only the label, and let the old entry go with the replaced snapshot.
const labels = new WeakMap<PlanDraftSnapshot, string | null>();
function planLabel(snapshot: PlanDraftSnapshot, thread: Thread) {
  if (!snapshot.text) return null;
  if (snapshot.persistence === "memory") return "";
  if (!labels.has(snapshot)) {
    const saved = decodePlan(snapshot.text, { agentId: thread.agent_id, threadId: thread.id });
    labels.set(snapshot, saved ? saved.proposal.goal.split(/\r?\n/, 1)[0].slice(0, 120) : null);
  }
  return labels.get(snapshot) ?? null;
}

/** Only threads in the authenticated history can supply sidebar labels.
 * Never use an edit, a step or a private memory-only goal as a chat title. */
export function usePlanLabel(thread: Thread | undefined) {
  const key = thread && planDraftKey(thread.workspace_id, thread.agent_id, thread.id);
  useEffect(() => { if (key) void planDrafts.restore(key); }, [key]);
  return useSyncExternalStore(planDrafts.subscribe,
    () => thread && key ? planLabel(planDrafts.read(key), thread) : null,
    () => null);
}

export function usePlanRecovery(
  workspaceId: string, agentId: string | undefined, threadId: string | null,
  verified: boolean, state: ProposalState & { submissionId?: string },
) {
  // A URL alone never grants access to a draft. Wait for the thread owner.
  const key = verified && threadId && agentId
    ? planDraftKey(workspaceId, agentId, threadId) : null;
  const snapshot = useSyncExternalStore(planDrafts.subscribe, () => planDrafts.read(key), serverSnapshot);
  const editing = state.phase === "review" && state.scope?.threadId === threadId && state.scope?.agentId === agentId;
  const saved = useMemo(() => key && agentId && threadId && !editing && snapshot.text
    ? decodePlan(snapshot.text, { agentId, threadId }) : null, [key, agentId, threadId, editing, snapshot.text]);

  useLayoutEffect(() => {
    if (!key) return;
    if (editing && state.submissionId) {
      const { text, memoryOnly } = encodePlan({ proposal: state, submissionId: state.submissionId, submitting: false });
      if (planDrafts.read(key).text !== text) void planDrafts.write(key, text, memoryOnly);
    } else {
      void planDrafts.restore(key);
    }
  }, [key, editing, state]);

  async function markSubmitting(submitting = true) {
    if (!key || !editing || !state.submissionId) return false;
    // Persist the identifier before the request leaves the tab. A lost response
    // must lead to a read-only check on return, never an automatic replay.
    const { text, memoryOnly } = encodePlan({ proposal: state, submissionId: state.submissionId, submitting });
    await planDrafts.write(key, text, memoryOnly);
    return planDrafts.read(key).text === text;
  }

  function clear() {
    if (!key) return;
    const current = planDrafts.read(key);
    // A late response may only clear its own draft.
    if (current.text !== snapshot.text && (!state.submissionId || !agentId || !threadId ||
      !current.text || decodePlan(current.text, { agentId, threadId })?.submissionId !== state.submissionId)) return;
    planDrafts.clear(key);
  }

  return {
    key, saved, persistence: snapshot.persistence, clear, markSubmitting,
    unavailable: !editing && (snapshot.persistence === "unavailable" || Boolean(snapshot.text && !saved)),
    retry: () => key && planDrafts.restore(key),
  };
}
