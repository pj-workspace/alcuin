"use client";

import type { AnswerUpdateMessagePart, MessageReferencePart, ReplyCorrectionInput, StudioAssistant, ArtifactReferenceMessagePart, AttachmentPassageMessagePart, AttachmentResource, CitationReferenceMessagePart, ContextAssembly, ExecutionEvent, Run, Thread } from "@alcuin/contracts";
import type { CreateRunOptions } from "@alcuin/sdk";
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import { alcuinApi } from "@/shared/lib/api";
import { followupStopState, hasUnansweredInteraction } from "@/features/studio/followup-stop-state";
import { observeRun, type ConnectionPhase } from "@/features/studio/run-connection";
import { stopRecoveryDelay } from "@/features/studio/stop-recovery";
import { boundedRunSnapshot } from "@/features/studio/run-snapshot-guard";
import {
  initialThreadSessionState,
  isCurrentSubmissionScope,
  optimisticTurn,
  threadSessionReducer,
  type ThreadDetailShape,
  type ThreadSessionState,
} from "@/features/studio/thread-session-reducer";

type SendOptions = {
  onRunAccepted?: (run: Run) => void;
  onAccepted?: () => void;
  runOptions?: Omit<CreateRunOptions, "updatesAnswer" | "correctsReply">;
  replyCorrection?: ReplyCorrectionInput;
  answerUpdate?: AnswerUpdateMessagePart;
  artifactReferences?: ArtifactReferenceMessagePart[];
  passageReference?: AttachmentPassageMessagePart;
  messageReferences?: MessageReferencePart[];
  citationReferences?: CitationReferenceMessagePart[];
};

type ToolRunInput = {
  label: string;
  tool: string;
  arguments: Record<string, unknown>;
  extensionManifestId: string;
  uiBlockId: string;
};

export function useThreadSession({
  agent,
  workspaceId = agent?.workspace_id,
  threadId,
  hostContext,
  onThreadCreated,
  onRunCreated,
}: {
  agent?: StudioAssistant;
  workspaceId?: string;
  threadId: string | null;
  hostContext: Record<string, unknown>;
  onThreadCreated: (thread: Thread) => void;
  onRunCreated: (runId: string) => Promise<void>;
}) {
  const [state, dispatch] = useReducer(threadSessionReducer, initialThreadSessionState);
  const [contextAssembly, setContextAssembly] = useState<ContextAssembly | null>(null);
  const [stopRecoveryRunId, setStopRecoveryRunId] = useState<string | null>(null);
  const stateRef = useRef(state);
  const loadGenerationRef = useRef(0);
  const hydrateRequest = useRef<AbortController | null>(null);
  const connection = useRef<{ runId: string; observer: ReturnType<typeof observeRun> } | null>(null);
  const [recovery, setRecovery] = useState<{ runId: string; phase: ConnectionPhase } | null>(null);
  const clearConnection = useCallback(() => {
    connection.current?.observer.dispose();
    connection.current = null;
    setRecovery(null);
  }, []);
  const reconnect = useCallback(() => connection.current?.observer.reconnect(), []);
  useEffect(() => {
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  }, [reconnect]);
  const contextRunRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const scopeRef = useRef({ workspaceId, agentId: agent?.id, threadId });
  const pendingThreadRef = useRef<{ scope: typeof scopeRef.current; promise: Promise<Thread> } | null>(null);
  const resumeRunRef = useRef<(run: Run, after: number) => void>(() => undefined);
  const eventQueueRef = useRef(new Map<string, ExecutionEvent[]>());
  const frameRef = useRef<number | null>(null);
  const stoppingRunRef = useRef<string | null>(null);
  const stopRequestRef = useRef<{ controller: AbortController; timer: ReturnType<typeof setTimeout> } | null>(null);

  const followupRef = useRef<{ check: () => void; cancel: () => void } | null>(null);

  useLayoutEffect(() => () => {
    followupRef.current?.cancel();
    const request = stopRequestRef.current;
    if (request) { clearTimeout(request.timer); request.controller.abort(); }
    stopRequestRef.current = null;
    stoppingRunRef.current = null;
  }, [workspaceId, agent?.id, threadId]);

  useLayoutEffect(() => {
    stateRef.current = state;
    followupRef.current?.check();
  }, [state]);
  useLayoutEffect(() => {
    const previous = scopeRef.current;
    // The navigation caused by our own newly created Thread keeps its submission.
    if (previous.workspaceId === workspaceId && previous.agentId === agent?.id && previous.threadId === threadId) return;
    if (previous.workspaceId === workspaceId && previous.agentId === agent?.id && previous.threadId === null && threadId
      && stateRef.current.thread?.id === threadId && stateRef.current.thread.agent_id === agent?.id && stateRef.current.thread.workspace_id === workspaceId) {
      previous.threadId = threadId;
    } else {
      scopeRef.current = { workspaceId, agentId: agent?.id, threadId };
      hydrateRequest.current?.abort();
      loadGenerationRef.current += 1;
      contextRunRef.current = null;
      clearConnection();
      eventQueueRef.current.clear();
      stateRef.current = initialThreadSessionState;
      dispatch({ type: "reset" });
      setContextAssembly(null);
      setStopRecoveryRunId(null);
    }
  }, [workspaceId, agent?.id, threadId, clearConnection]);

  const flushEvents = useCallback(() => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
    const batches = [...eventQueueRef.current.entries()];
    eventQueueRef.current.clear();
    for (const [runId, events] of batches) {
      dispatch({ type: "events.appended", runId, events });
    }
  }, []);

  const queueEvent = useCallback((runId: string, event: ExecutionEvent) => {
    if (!mountedRef.current) return;
    const queued = eventQueueRef.current.get(runId) ?? [];
    queued.push(event);
    eventQueueRef.current.set(runId, queued);
    if (frameRef.current === null) {
      frameRef.current = window.requestAnimationFrame(() => {
        frameRef.current = null;
        flushEvents();
      });
    }
  }, [flushEvents]);

  const loadContext = useCallback(async (runId: string) => {
    contextRunRef.current = runId;
    try {
      const assembly = await alcuinApi.getRunContext(runId);
      if (mountedRef.current && contextRunRef.current === runId) setContextAssembly(assembly);
    } catch {
      if (mountedRef.current && contextRunRef.current === runId) setContextAssembly(null);
    }
  }, []);

  const hydrate = useCallback(async (requestedThreadId: string) => {
    hydrateRequest.current?.abort();
    const controller = new AbortController();
    hydrateRequest.current = controller;
    const generation = ++loadGenerationRef.current;
    if (stateRef.current.thread?.id !== requestedThreadId) {
      contextRunRef.current = null;
      setContextAssembly(null);
    }
    dispatch({ type: "hydrate.started", threadId: requestedThreadId });
    try {
      const detail: ThreadDetailShape = await boundedRunSnapshot((timeout) =>
        alcuinApi.getThread(requestedThreadId, AbortSignal.any([controller.signal, timeout])));
      if (generation !== loadGenerationRef.current) return;
      if (requestedThreadId !== detail.thread.id || (scopeRef.current.workspaceId && scopeRef.current.workspaceId !== detail.thread.workspace_id)
        || (scopeRef.current.agentId && scopeRef.current.agentId !== detail.thread.agent_id)) throw new Error("Unexpected conversation receipt");
      const latestRun = [...detail.runs]
        .sort((left, right) => Date.parse(left.created_at) - Date.parse(right.created_at))
        .at(-1);
      const snapshot = latestRun ? await boundedRunSnapshot((timeout) =>
        alcuinApi.getRun(latestRun.id, AbortSignal.any([controller.signal, timeout]))).catch(() => null) : null;
      if (generation !== loadGenerationRef.current) return;
      const receipt = snapshot && snapshot.id === latestRun?.id && snapshot.thread_id === detail.thread.id
        && snapshot.workspace_id === detail.thread.workspace_id ? snapshot : null;
      const latestRunSnapshot = receipt ?? latestRun;
      const latestRunEvents = receipt?.events ?? [];
      const hydratedDetail = latestRunSnapshot ? {
        ...detail,
        runs: detail.runs.map((run) => run.id === latestRunSnapshot.id ? latestRunSnapshot : run),
      } : detail;
      dispatch({
        type: "hydrate.completed",
        detail: hydratedDetail,
        latestRunEvents,
        latestRunStatus: latestRunSnapshot?.status,
        latestRunId: latestRunSnapshot?.id,
      });
      if (latestRunSnapshot) void loadContext(latestRunSnapshot.id);
      else {
        contextRunRef.current = null;
        setContextAssembly(null);
      }
      const displayed = stateRef.current.thread?.id === requestedThreadId
        ? stateRef.current.turns.find(turn => turn.runId === latestRunSnapshot?.id) : undefined;
      if (displayed && ["completed", "cancelled", "failed"].includes(displayed.status)) {
        clearConnection();
      } else if (latestRunSnapshot && (latestRunSnapshot.status === "cancel_requested" || (displayed?.status === "cancel_requested" && ["queued", "running"].includes(latestRunSnapshot.status)))) {
        clearConnection();
        setStopRecoveryRunId(latestRunSnapshot.id);
      } else if (latestRunSnapshot?.status === "queued" || latestRunSnapshot?.status === "running") {
        const after = latestRunEvents.reduce((highest, event) => event.run_id === latestRunSnapshot.id ? Math.max(highest, event.sequence) : highest, 0);
        resumeRunRef.current(latestRunSnapshot, after);
      } else clearConnection();
    } catch (error) {
      if (generation !== loadGenerationRef.current) return;
      dispatch({
        type: "hydrate.failed",
        message: error instanceof Error ? error.message : "Unable to load thread",
      });
    }
  }, [clearConnection, loadContext]);

  useEffect(() => {
    if (!threadId) {
      hydrateRequest.current?.abort();
      loadGenerationRef.current += 1;
      contextRunRef.current = null;
      setContextAssembly(null);
      stateRef.current = initialThreadSessionState;
      dispatch({ type: "reset" });
      return;
    }
    if (stateRef.current.thread?.id === threadId) return;
    void hydrate(threadId);
  }, [hydrate, threadId, workspaceId, agent?.id]);

  useEffect(() => {
    const eventQueue = eventQueueRef.current;
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      connection.current?.observer.dispose();
      connection.current = null;
      hydrateRequest.current?.abort();
      loadGenerationRef.current += 1;
      contextRunRef.current = null;
      eventQueue.clear();
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    };
  }, []);

  const ensureThread = useCallback(async (): Promise<Thread> => {
    const scope = scopeRef.current;
    const existing = stateRef.current.thread;
    if (existing && existing.agent_id === agent?.id && existing.workspace_id === scope.workspaceId && (!scope.threadId || scope.threadId === existing.id)) return existing;
    if (!agent) throw new Error("Agent is unavailable");
    if (scope.threadId) throw new Error("Wait for the conversation to finish loading");
    if (pendingThreadRef.current?.scope === scope) return pendingThreadRef.current.promise;
    const promise = (async () => {
      const thread = await alcuinApi.createThread(agent.is_chat_default ? undefined : agent.id, hostContext);
      if (!mountedRef.current || scopeRef.current !== scope) throw new DOMException("Conversation changed", "AbortError");
      dispatch({ type: "thread.created", thread });
      stateRef.current = { ...stateRef.current, thread };
      onThreadCreated(thread);
      return thread;
    })();
    pendingThreadRef.current = { scope, promise };
    try { return await promise; }
    finally { if (pendingThreadRef.current?.promise === promise) pendingThreadRef.current = null; }
  }, [agent, hostContext, onThreadCreated]);

  useEffect(() => {
    const runId = stopRecoveryRunId;
    if (!runId || state.activeRunId !== runId) return;
    const scope = scopeRef.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let attempt = 0;
    const current = () => !disposed && mountedRef.current && scopeRef.current === scope
      && stateRef.current.activeRunId === runId;
    const schedule = () => {
      if (!current()) return;
      const delay = stopRecoveryDelay(attempt++);
      if (delay === null) {
        dispatch({ type: "stop.disconnected", runId });
        setStopRecoveryRunId(null);
        return;
      }
      timer = setTimeout(async () => {
        controller = new AbortController();
        requestTimer = setTimeout(() => controller?.abort(), 5_000);
        try {
          const snapshot = await alcuinApi.getRun(runId, controller.signal);
          if (!current()) return;
          if (snapshot.id !== runId || snapshot.thread_id !== stateRef.current.thread?.id
            || snapshot.workspace_id !== stateRef.current.thread.workspace_id) throw new Error("Unexpected stop receipt");
          flushEvents();
          dispatch({ type: "events.appended", runId, events: snapshot.events });
          dispatch({ type: "run.settled", runId, status: snapshot.status, canBranch: snapshot.can_branch, canReviseQuestion: snapshot.can_revise_question });
          if (["cancelled", "completed", "failed"].includes(snapshot.status)) {
            setStopRecoveryRunId(null);
            void Promise.allSettled([loadContext(runId), onRunCreated(runId)]);
            return;
          }
        } catch { /* Keep the accepted stop visible until bounded recovery ends. */ }
        finally { clearTimeout(requestTimer); }
        schedule();
      }, delay);
    };
    schedule();
    return () => { disposed = true; clearTimeout(timer); clearTimeout(requestTimer); controller?.abort(); };
  }, [stopRecoveryRunId, state.activeRunId, threadId, agent?.id, flushEvents, loadContext, onRunCreated]);

  const resumeRun = useCallback(async (run: Run, after: number) => {
    if (connection.current?.runId === run.id && !connection.current.observer.finished) return;
    clearConnection();
    const scope = scopeRef.current;
    let stopping = run.status === "cancel_requested";
    const current = () => mountedRef.current && scopeRef.current === scope && connection.current?.observer === observer;
    const observer = observeRun({
      after,
      changed: (phase) => { if (current()) setRecovery(phase ? { runId: run.id, phase } : null); },
      listen: (cursor, signal, received, onOpen) => alcuinApi.streamRun(run.id, (event) => {
        if (!current() || event.run_id !== run.id) return;
        queueEvent(run.id, event);
        stopping ||= event.type === "run.cancel_requested";
        received(event.sequence, ["run.completed", "run.failed", "run.cancelled"].includes(event.type));
      }, cursor, signal, { onOpen, maxReconnects: 0 }),
      reconcile: async (signal) => {
        flushEvents();
        const snapshot = await boundedRunSnapshot((timeout) => alcuinApi.getRun(run.id, AbortSignal.any([signal, timeout])))
          .catch(error => {
            if (!stopping || !current()) throw error;
            setStopRecoveryRunId(run.id);
            return null;
          });
        if (!snapshot || !current()) return { after: 0, live: false };
        if (snapshot.id !== run.id || snapshot.thread_id !== run.thread_id || snapshot.workspace_id !== run.workspace_id) {
          throw new Error("Unexpected run receipt");
        }
        dispatch({ type: "events.appended", runId: run.id, events: snapshot.events });
        dispatch({ type: "run.settled", runId: run.id, status: snapshot.status, canBranch: snapshot.can_branch, canReviseQuestion: snapshot.can_revise_question });
        if (snapshot.status === "cancel_requested") setStopRecoveryRunId(run.id);
        const live = snapshot.status === "queued" || snapshot.status === "running";
        if (!live) void Promise.allSettled([loadContext(run.id), onRunCreated(run.id)]);
        return {
          after: snapshot.events.reduce((highest, event) => event.run_id === run.id ? Math.max(highest, event.sequence) : highest, 0),
          live,
        };
      },
    });
    connection.current = { runId: run.id, observer };
    await observer.start();
  }, [clearConnection, flushEvents, loadContext, onRunCreated, queueEvent]);

  useEffect(() => { resumeRunRef.current = resumeRun; }, [resumeRun]);

  const send = useCallback(async (
    input: string,
    attachments: AttachmentResource[] = [],
    options: SendOptions = {},
  ) => {
    const value = input.trim();
    if ((!value && attachments.length === 0) || !agent) return;
    if (["submitting", "streaming", "waiting_for_approval", "waiting_for_input"].includes(stateRef.current.phase)) return;
    const optimisticId = `optimistic-${crypto.randomUUID()}`;
    let connectedRun: Run | null = null;
    const references = options.artifactReferences ?? [];
    const passage = options.passageReference;
    const citations = options.citationReferences ?? [];
    const messages = options.messageReferences ?? [];
    const hasReferences = !!(references.length || passage || citations.length || messages.length);
    if (hasReferences && !value) return;
    const scope = scopeRef.current;
    let targetThreadId: string | null = null;
    const current = () => isCurrentSubmissionScope(scope, scopeRef.current, mountedRef.current, targetThreadId);
    stateRef.current = { ...stateRef.current, phase: "submitting" };
    const turn = optimisticTurn(optimisticId, value, attachments, references, passage, citations, messages);
    const revisionRunId = options.runOptions?.revisesRunId;
    const update = options.answerUpdate;
    const correction = options.replyCorrection;
    const privateEdit = Boolean(update || correction);
    const submitted = { type: "turn.submitted" as const, turn: {
      ...turn,
      answerUpdate: update,
      replyCorrectionRunId: correction?.run_id,
      questionRevision: revisionRunId ? { runId: revisionRunId } : undefined,
      webQuery: options.runOptions?.webQuery, followupToRunId: options.runOptions?.followupToRunId,
      followupDelivery: options.runOptions?.followupDelivery,
    } };
    // Keep private edits in their dialog until the server accepts the source and the text.
    dispatch(privateEdit ? { type: "answer.sending" } : submitted);
    try {
      const thread = await ensureThread();
      targetThreadId = thread.id;
      if (!current()) return;
      const run = await alcuinApi.createRun(thread.id, value, attachments.map((attachment) => attachment.id), {
        ...options.runOptions,
        updatesAnswer: update,
        correctsReply: correction,
        ...(references.length ? { artifactReferences: references.map(({ artifact_id, version, selection }) => ({
          artifact_id, expected_version: version, ...(selection ? { selection } : {}),
        })) } : {}),
        passageReference: passage,
        citationReferences: citations,
        messageReferences: messages.map(({ thread_id, run_id, role, start, end }) => ({ thread_id, run_id, role, start, end })),
      });
      connectedRun = run;
      // Acknowledgement belongs to the submitted conversation, even after navigation.
      options.onRunAccepted?.(run);
      if (!current()) return;
      if (privateEdit) dispatch(submitted);
      dispatch({ type: "run.created", optimisticId, run });
      stateRef.current = { ...stateRef.current, activeRunId: run.id, phase: "streaming" };
      options.onAccepted?.();
      if ((hasReferences || privateEdit) && run.input_message_id) {
        void boundedRunSnapshot(async (signal) => {
          let after = 0;
          while (current() && !signal.aborted) {
            const messages = await alcuinApi.listThreadMessages(run.thread_id, { after, limit: 500, signal });
            if (!current() || signal.aborted) return;
            const message = messages.find((item) => item.id === run.input_message_id
              && item.run_id === run.id && item.thread_id === run.thread_id && item.role === "user");
            if (message) {
              dispatch({ type: "references.hydrated", threadId: run.thread_id, runId: run.id, message });
              return;
            }
            if (messages.length < 500) return;
            const next = Math.max(...messages.map((item) => item.sequence));
            if (next <= after) return;
            after = next;
          }
        }).catch(() => undefined);
      }
      void loadContext(run.id);
      await resumeRun(run, 0);
    } catch (error) {
      if (!current()) return;
      if (!connectedRun) dispatch(privateEdit ? { type: "answer.rejected" } :
        { type: "turn.failed", optimisticId, message: error instanceof Error ? error.message : "Run failed" });
      throw error;
    }
  }, [agent, ensureThread, loadContext, resumeRun]);

  const runTool = useCallback(async (input: ToolRunInput, options: SendOptions = {}) => {
    if (!agent) return;
    if (["submitting", "streaming", "waiting_for_approval", "waiting_for_input"].includes(stateRef.current.phase)) return;
    const optimisticId = `optimistic-${crypto.randomUUID()}`;
    let connectedRun: Run | null = null;
    const scope = scopeRef.current;
    const current = () => mountedRef.current && scopeRef.current === scope;
    stateRef.current = { ...stateRef.current, phase: "submitting" };
    dispatch({ type: "turn.submitted", turn: optimisticTurn(optimisticId, input.label, []) });
    try {
      const thread = await ensureThread();
      if (!current()) return;
      const run = await alcuinApi.createToolRun(
        thread.id,
        input.label,
        input.tool,
        input.arguments,
        input.extensionManifestId,
        input.uiBlockId,
      );
      connectedRun = run;
      if (!current()) return;
      dispatch({ type: "run.created", optimisticId, run });
      stateRef.current = { ...stateRef.current, activeRunId: run.id, phase: "streaming" };
      options.onAccepted?.();
      void loadContext(run.id);
      await resumeRun(run, 0);
    } catch (error) {
      if (!current()) return;
      if (!connectedRun) dispatch({ type: "turn.failed", optimisticId, message: error instanceof Error ? error.message : "Extension action failed" });
      throw error;
    }
  }, [agent, ensureThread, loadContext, resumeRun]);

  const refresh = useCallback(async () => {
    flushEvents();
    const currentThreadId = stateRef.current.thread?.id ?? threadId;
    if (currentThreadId) await hydrate(currentThreadId);
  }, [flushEvents, hydrate, threadId]);

  const requestStop = useCallback(async (expectedRunId?: string) => {
    const runId = stateRef.current.activeRunId;
    if (!runId || (expectedRunId && expectedRunId !== runId) || stoppingRunRef.current === runId) return false;
    const scope = scopeRef.current;
    const currentThreadId = stateRef.current.thread?.id;
    const isCurrent = () => mountedRef.current && scopeRef.current === scope && stateRef.current.activeRunId === runId;
    stoppingRunRef.current = runId;
    setStopRecoveryRunId(null);
    dispatch({ type: "stop.requested", runId });
    const boundedRequest = async <T,>(request: (signal: AbortSignal) => Promise<T>): Promise<T> => {
      const controller = new AbortController();
      const entry = { controller, timer: setTimeout(() => controller.abort(), 5_000) };
      stopRequestRef.current = entry;
      try { return await request(controller.signal); }
      finally {
        clearTimeout(entry.timer);
        if (stopRequestRef.current === entry) stopRequestRef.current = null;
      }
    };
    try {
      let snapshot;
      let accepted = true;
      try { snapshot = await boundedRequest((signal) => alcuinApi.cancelRun(runId, signal)); }
      catch {
        accepted = false;
        if (!isCurrent()) return false;
        snapshot = await boundedRequest((signal) => alcuinApi.getRun(runId, signal));
      }
      if (snapshot.id !== runId || snapshot.thread_id !== currentThreadId) throw new Error("Unexpected stop receipt");
      const confirmed = accepted && ["cancel_requested", "cancelled", "completed"].includes(snapshot.status)
        && (!expectedRunId || !hasUnansweredInteraction(snapshot.events));
      if (!isCurrent()) return confirmed;
      flushEvents();
      dispatch({ type: "events.appended", runId, events: snapshot.events });
      dispatch({ type: "run.settled", runId, status: snapshot.status, canBranch: snapshot.can_branch, canReviseQuestion: snapshot.can_revise_question });
      if (!["cancel_requested", "cancelled", "completed", "failed"].includes(snapshot.status)) {
        dispatch({ type: "stop.failed", runId });
      } else if (snapshot.status !== "cancel_requested") {
        clearConnection();
        void Promise.allSettled([loadContext(runId), onRunCreated(runId)]);
      } else {
        setStopRecoveryRunId(runId);
        // The accepted-stop observer now owns recovery for this run.
        clearConnection();
      }
      return confirmed;
    } catch {
      if (isCurrent()) dispatch({ type: stateRef.current.turns.some((turn) => turn.runId === runId && turn.status === "cancel_requested") ? "stop.disconnected" : "stop.failed", runId });
      return false;
    } finally {
      if (stoppingRunRef.current === runId) stoppingRunRef.current = null;
    }
  }, [clearConnection, flushEvents, loadContext, onRunCreated]);

  const stop = useCallback(async () => { await requestStop(); }, [requestStop]);

  const stopForFollowup = useCallback((runId: string): Promise<boolean> => {
    const current = stateRef.current;
    const conversationId = current.thread?.id;
    if (!mountedRef.current || !conversationId || (threadId && threadId !== conversationId)
      || current.thread?.agent_id !== agent?.id || current.stop?.pending || followupRef.current || stoppingRunRef.current
      || current.turns.at(-1)?.status === "cancel_requested"
      || followupStopState(current, conversationId, runId) !== "running") return Promise.resolve(false);

    const scope = scopeRef.current;
    return new Promise((resolve) => {
      let accepted = false;
      const finish = (ready: boolean) => {
        if (followupRef.current !== waiter) return;
        clearTimeout(timer);
        followupRef.current = null;
        resolve(ready);
      };
      const waiter = {
        cancel: () => finish(false),
        check: () => {
          const result = followupStopState(stateRef.current, conversationId, runId);
          if (!mountedRef.current || scopeRef.current !== scope || result === "blocked" || stateRef.current.stop?.error) finish(false);
          else if (accepted && result === "ready") finish(true);
        },
      };
      const timer = setTimeout(waiter.cancel, 20_000);
      followupRef.current = waiter;
      void requestStop(runId).then((confirmed) => {
        if (!confirmed) return waiter.cancel();
        accepted = true;
        waiter.check();
      }, waiter.cancel);
    });
  }, [agent?.id, threadId, requestStop]);

  return {
    state,
    contextAssembly,
    connectionRecovery: recovery && recovery.runId === state.activeRunId && state.phase === "streaming"
      && state.thread?.workspace_id === workspaceId && state.thread?.agent_id === agent?.id
      && (!threadId || state.thread?.id === threadId) && !state.stop?.pending ? recovery : null,
    reconnect,
    ensureThread,
    send,
    runTool,
    refresh,
    stop,
    stopForFollowup,
    running: state.phase === "submitting" || state.phase === "streaming",
    blocked: ["submitting", "streaming", "waiting_for_approval", "waiting_for_input"].includes(state.phase),
  };
}

export type ThreadSessionController = ReturnType<typeof useThreadSession>;
export type { ThreadSessionState };
