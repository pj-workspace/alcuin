"use client";

import type { TaskPlanProposal, TaskPlanProposalRequest, Thread } from "@alcuin/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { alcuinApi } from "@/shared/lib/api";
import { planChanges, type PlanChange } from "./plan-changes";
import type { TaskPlanDraft } from "./task-session-reducer";
import { usePlanRecovery } from "./use-plan-recovery";
import type { SavedPlan } from "./plan-draft-codec";

type Profile = Omit<TaskPlanProposalRequest, "goal" | "refinement">;
type Refinement = { instruction: string } & (
  | { phase: "editing" | "pending" | "error" | "same" }
  | { phase: "preview"; result: TaskPlanProposal; changes: PlanChange[] }
);

export type ProposalState = {
  scope: { agentId?: string; threadId: string | null } | null;
  phase: "idle" | "generating" | "review" | "error";
  draft: TaskPlanDraft | null;
  goal: string;
  model: string | null;
  error: string | null;
  profile: Profile;
  requestText?: string;
  refinement?: Refinement;
  undo?: { draft: TaskPlanDraft; instruction: string; profile: Profile; model: string | null };
};

function suggestedSteps(result: TaskPlanProposal) {
  return result.steps.map((step, ordinal) => ({ ...step, id: `proposal:${ordinal}`, ordinal }));
}

const emptyState: ProposalState = { scope: null, phase: "idle", draft: null, goal: "", model: null, error: null, profile: {} };

/** The live editor is detached on navigation. Only explicit discard removes its local copy. */
export function useTaskProposal({ workspaceId, agentId, threadId, verified, ensureThread }: {
  workspaceId: string;
  verified: boolean;
  agentId?: string;
  threadId: string | null;
  ensureThread: () => Promise<Thread>;
}) {
  const [live, setState] = useState<ProposalState & { submissionId?: string; workspaceId?: string }>(emptyState);
  const state = live.workspaceId && live.workspaceId !== workspaceId ? { ...emptyState, workspaceId } : live;
  const recovery = usePlanRecovery(workspaceId, agentId, threadId, verified, state);
  const scopeRef = useRef({ workspaceId, agentId, threadId });
  const requestRef = useRef<{ controller: AbortController; agentId?: string; threadId: string | null; creating: boolean } | null>(null);
  const mountedRef = useRef(true);
  const originRef = useRef<{ agentId?: string; threadId: string | null } | null>(null);

  const cancel = useCallback(() => {
    requestRef.current?.controller.abort();
    requestRef.current = null;
    originRef.current = null;
    setState(emptyState);
  }, []);

  useEffect(() => {
    if (scopeRef.current.workspaceId !== workspaceId) cancel();
    scopeRef.current = { workspaceId, agentId, threadId };
    const request = requestRef.current;
    const origin = originRef.current;
    if (request && (request.agentId !== agentId || (request.threadId !== threadId && !(request.creating && (threadId === null || request.threadId === null))))) cancel();
    else if (origin && (origin.agentId !== agentId || origin.threadId !== threadId)) cancel();
    if (request?.creating && request.threadId === threadId && threadId !== null) request.creating = false;
  }, [workspaceId, agentId, threadId, cancel]);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; requestRef.current?.controller.abort(); };
  }, []);

  const generate = useCallback(async (goal: string, profile: Profile = {}) => {
    const value = goal.trim();
    if (!value || !scopeRef.current.agentId) return;
    requestRef.current?.controller.abort();
    const request = { controller: new AbortController(), ...scopeRef.current, creating: !scopeRef.current.threadId };
    requestRef.current = request;
    originRef.current = null;
    setState({ ...emptyState, workspaceId, scope: { ...scopeRef.current }, phase: "generating", goal: value, profile });
    const isCurrent = () => mountedRef.current && requestRef.current === request && !request.controller.signal.aborted
      && scopeRef.current.agentId === request.agentId
      && (scopeRef.current.threadId === request.threadId || (request.creating && scopeRef.current.threadId === null));
    try {
      const thread = await ensureThread();
      const currentThreadId = scopeRef.current.threadId;
      if (request.controller.signal.aborted || requestRef.current !== request || !mountedRef.current
        || scopeRef.current.agentId !== request.agentId
        || (currentThreadId !== null && currentThreadId !== thread.id)) return;
      request.threadId = thread.id;
      if (currentThreadId === thread.id) request.creating = false;
      setState((current) => ({ ...current, scope: { agentId: request.agentId, threadId: thread.id } }));
      const result = await alcuinApi.proposeTaskPlan(thread.id, { goal: value, ...profile }, request.controller.signal);
      if (!isCurrent()) return;
      originRef.current = { agentId: request.agentId, threadId: thread.id };
      setState({
        workspaceId, scope: { agentId: request.agentId, threadId: thread.id },
        phase: "review", goal: result.goal, model: result.model, error: null, submissionId: crypto.randomUUID(),
        profile: { provider_override: profile.provider_override, model_override: result.model, reasoning_effort: result.reasoning_effort },
        draft: { goal: result.goal, steps: suggestedSteps(result) },
      });
    } catch (error) {
      if (!isCurrent()) return;
      originRef.current = { agentId: request.agentId, threadId: request.threadId };
      setState({ ...emptyState, workspaceId, scope: { agentId: request.agentId, threadId: request.threadId }, phase: "error", goal: value, profile, error: error instanceof Error ? error.message : "Planning unavailable" });
    } finally {
      if (requestRef.current === request) {
        if (!isCurrent()) cancel();
        requestRef.current = null;
      }
    }
  }, [cancel, ensureThread, workspaceId]);

  const writeManually = useCallback(() => {
    const submissionId = crypto.randomUUID();
    setState((current) => ({
      ...current, phase: "review", error: null, model: null, submissionId,
      draft: { goal: current.goal, steps: [{ id: "manual:0", ordinal: 0, title: "", description: "" }] },
    }));
  }, []);

  function resume(saved: SavedPlan) {
    const scope = saved.proposal.scope;
    if (!verified || !scope || scope.threadId !== threadId || scope.agentId !== agentId) return;
    originRef.current = scope;
    setState({ ...saved.proposal, workspaceId, submissionId: saved.submissionId });
  }

  // The proposal stays intact until the operator accepts the entire suggested
  // sequence. Never reuse a request, draft or undo snapshot in a different chat.
  function editRequest(instruction?: string) {
    if (state.refinement?.phase === "pending") {
      requestRef.current?.controller.abort();
      requestRef.current = null;
    }
    setState(current => ({
      ...current, refinement: { phase: "editing", instruction: instruction ?? current.refinement?.instruction ?? current.requestText ?? "" },
    }));
  }

  async function previewChanges() {
    const { draft, scope, refinement, profile } = state;
    const instruction = (refinement?.instruction ?? state.requestText)?.trim();
    if (!draft || !scope?.threadId || !instruction || requestRef.current || refinement?.phase === "preview") return;
    const request = { ...scope, controller: new AbortController(), creating: false };
    requestRef.current = request;
    function show(next: Refinement) {
      if (request.controller.signal.aborted || request !== requestRef.current || !mountedRef.current) return;
      setState(current => current.draft === draft ? { ...current, refinement: next } : current);
    }
    show({ phase: "pending", instruction });
    try {
      const result = await alcuinApi.proposeTaskPlan(scope.threadId, {
        ...profile, goal: draft.goal.trim(),
        refinement: { instruction, steps: draft.steps.map(({ title, description }) => ({ title, description })) },
      }, request.controller.signal);
      const changes = planChanges(draft.steps, result.steps);
      show(changes.every(change => change.kind === "unchanged")
        ? { phase: "same", instruction }
        : { phase: "preview", instruction, result, changes });
    } catch {
      show({ phase: "error", instruction });
    } finally {
      if (request === requestRef.current) requestRef.current = null;
    }
  }

  function applyChanges() {
    setState(current => {
      const { draft, refinement, model, profile } = current;
      if (!draft || refinement?.phase !== "preview") return current;
      const { result, instruction } = refinement;
      return {
        ...current, draft: { ...draft, steps: suggestedSteps(result) }, refinement: undefined, requestText: undefined,
        model: result.model, profile: { ...profile, model_override: result.model, reasoning_effort: result.reasoning_effort },
        undo: { draft, instruction, model, profile },
      };
    });
  }

  return {
    ...state, generate, cancel, writeManually, resume, recovery,
    editRequest, previewChanges, applyChanges,
    canRefine: Boolean(state.scope?.threadId && state.draft?.goal.trim() && state.draft.steps.every(step => step.title.trim())),
    setRequestText: (requestText: string) => setState(current => ({ ...current, requestText })),
    discardChanges: () => setState(current => ({ ...current, refinement: undefined, requestText: undefined })),
    undoChanges: () => setState(current => {
      if (!current.undo || current.refinement) return current;
      const { draft, model, profile } = current.undo;
      return { ...current, draft, model, profile, undo: undefined };
    }),
    changeDraft: (draft: TaskPlanDraft) => setState(current => current.refinement ? current : { ...current, draft, undo: undefined }),
  };
}

export type TaskProposalController = ReturnType<typeof useTaskProposal>;
