"use client";

import type {
  MessageReferencePart,
  Task,
  TaskCommand,
  TaskCommandName,
  TaskCreate,
  TaskEvent,
  TaskStatus,
  Thread,
} from "@alcuin/contracts";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { AlcuinApiError, SseHttpError } from "@alcuin/sdk";
import { alcuinApi } from "@/shared/lib/api";
import type { GuidanceTarget } from "../composer-draft-store";
import { guidanceDestinations, isTaskTerminal, shouldRefreshGuidance } from "./task-projection";
import {
  initialTaskSessionState,
  taskSessionReducer,
  withdrawalCommand,
  type TaskPlanDraft,
  type TaskSessionAction,
} from "./task-session-reducer";

const TASK_RECONNECT_MS = 900;

function taskUnavailable(error: unknown) {
  return (error instanceof AlcuinApiError || error instanceof SseHttpError) && [401, 403, 404, 410].includes(error.status);
}

function waitForRecovery(attempt: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(wake, Math.min(TASK_RECONNECT_MS * 2 ** attempt, 15_000));
    function wake() {
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      signal.removeEventListener("abort", wake);
      resolve();
    }
    window.addEventListener("online", wake);
    signal.addEventListener("abort", wake, { once: true });
  });
}

type TaskControlCommand = Extract<TaskCommandName, "start" | "pause" | "resume" | "cancel" | "retry">;

export function useTaskSession({
  threadId,
  ensureThread,
  targetTaskId,
  workspaceId,
}: {
  threadId: string | null;
  targetTaskId?: string;
  workspaceId?: string;
  ensureThread: () => Promise<Thread>;
}) {
  const [state, dispatch] = useReducer(taskSessionReducer, initialTaskSessionState);
  const stateRef = useRef(state);
  const generationRef = useRef(0);
  const mountedRef = useRef(false);
  const scopeRef = useRef({ threadId, revision: 0 });
  const creatingRef = useRef(false);
  const decisionRef = useRef<{ taskId: string; approvalId: string } | null>(null);
  const [decidingTaskId, setDecidingTaskId] = useState<string | null>(null);
  const streamRef = useRef<{ taskId: string; controller: AbortController } | null>(null);
  const lookupRef = useRef<AbortController | null>(null);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => {
    if (scopeRef.current.threadId !== threadId) scopeRef.current = { threadId, revision: scopeRef.current.revision + 1 };
  }, [threadId]);

  const commit = useCallback((action: TaskSessionAction) => {
    stateRef.current = taskSessionReducer(stateRef.current, action);
    dispatch(action);
  }, []);

  const stopStream = useCallback(() => {
    streamRef.current?.controller.abort();
    streamRef.current = null;
  }, []);

  const baseTask = state.projection.baseTask;
  useEffect(() => {
    if (baseTask && isTaskTerminal(baseTask.status) && streamRef.current?.taskId === baseTask.id) stopStream();
  }, [baseTask, stopStream]);

  const connect = useCallback((task: Task, after = 0) => {
    if (!mountedRef.current || isTaskTerminal(task.status)) return;
    if (streamRef.current?.taskId === task.id) return;
    stopStream();
    const controller = new AbortController();
    const generation = generationRef.current;
    streamRef.current = { taskId: task.id, controller };
    const current = () => mountedRef.current && generation === generationRef.current && !controller.signal.aborted;
    const unavailable = () => {
      stopStream();
      commit({ type: "task.unavailable" });
    };
    const readSnapshot = async () => {
      const snapshot = await alcuinApi.getTask(task.id, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (current() && (snapshot.id !== task.id || snapshot.thread_id !== task.thread_id || snapshot.workspace_id !== task.workspace_id)) {
        unavailable();
      }
      return snapshot;
    };
    let detailRequest = 0;
    let retryDetail: number | undefined;
    const refreshInteractions = async () => {
      const request = ++detailRequest;
      window.clearTimeout(retryDetail);
      try {
        const snapshot = await readSnapshot();
        if (current() && request === detailRequest) commit({ type: "snapshot.received", task: snapshot });
      } catch (error) {
        if (!current() || request !== detailRequest) return;
        if (taskUnavailable(error)) return unavailable();
        retryDetail = window.setTimeout(() => void refreshInteractions(), TASK_RECONNECT_MS);
      }
    };

    // Keep one read-only observer for the stream and its snapshot retries. No task
    // command or user response is part of the recovery loop.
    void (async () => {
      let failures = 0;
      let cursor = after;
      try {
        while (current()) {
          try {
            await alcuinApi.streamTask(task.id, (event: TaskEvent) => {
              if (!current()) return;
              failures = 0;
              commit({ type: "events.received", events: [event] });
              const approvalStepSettled = (event.type === "task.step.completed" || event.type === "task.step.failed")
                && stateRef.current.projection.task?.approvals?.some(item => item.step_id === event.step_id
                  && (item.state === "pending" || item.state === "approved"));
              const refreshGuidance = shouldRefreshGuidance(stateRef.current.projection.baseTask, event);
              if (refreshGuidance || event.type === "task.waiting_for_approval" || approvalStepSettled
                || (event.type === "task.waiting_for_user" && typeof event.payload.input_id === "string")
                || (event.type === "task.resumed" && (event.payload.input_id || event.payload.approval_id))) void refreshInteractions();
            }, cursor, controller.signal);
          } catch (error) {
            if (!current()) return;
            if (taskUnavailable(error)) return unavailable();
            commit({ type: "stream.disconnected" });
          }
          detailRequest += 1;
          window.clearTimeout(retryDetail);
          let retried = false;
          while (current()) {
            try {
              const snapshot = await readSnapshot();
              if (!current()) return;
              commit({ type: "snapshot.received", task: snapshot });
              if (isTaskTerminal(snapshot.status)) return;
              cursor = stateRef.current.projection.lastSequence;
              // A failed snapshot already waited. Resume immediately when back online.
              if (!retried) await waitForRecovery(failures++, controller.signal);
              break;
            } catch (error) {
              if (!current()) return;
              if (taskUnavailable(error)) return unavailable();
              commit({ type: "stream.disconnected" });
              retried = true;
              await waitForRecovery(failures++, controller.signal);
            }
          }
        }
      } finally {
        detailRequest += 1;
        window.clearTimeout(retryDetail);
        if (streamRef.current?.controller === controller) stopStream();
      }
    })();
  }, [commit, stopStream]);

  const hydrate = useCallback(async (requestedThreadId: string) => {
    const generation = ++generationRef.current;
    lookupRef.current?.abort();
    const lookup = new AbortController();
    lookupRef.current = lookup;
    stopStream();
    commit({ type: "hydrate.started" });
    try {
      const target = targetTaskId ?? (await alcuinApi.listTasks({
        threadId: requestedThreadId, currentFirst: true, limit: 1, signal: lookup.signal,
      }))[0]?.id;
      if (!mountedRef.current || generation !== generationRef.current) return;
      const detail = target ? await alcuinApi.getTask(target, lookup.signal) : null;
      const snapshot = detail && detail.id === target && detail.thread_id === requestedThreadId && (!workspaceId || detail.workspace_id === workspaceId) ? detail : null;
      if (!mountedRef.current || generation !== generationRef.current) return;
      commit({ type: "hydrate.completed", task: snapshot });
      if (snapshot && !isTaskTerminal(snapshot.status)) connect(snapshot, 0);
      return snapshot;
    } catch (error) {
      if (!mountedRef.current || generation !== generationRef.current) return;
      if (taskUnavailable(error)) return commit({ type: "task.unavailable" });
      commit({
        type: "hydrate.failed",
        message: error instanceof Error ? error.message : "Unable to load Task",
      });
    } finally {
      if (lookupRef.current === lookup) lookupRef.current = null;
    }
  }, [commit, connect, stopStream, targetTaskId, workspaceId]);

  useEffect(() => {
    mountedRef.current = true;
    if (!threadId) {
      generationRef.current += 1;
      stopStream();
      commit({ type: "reset" });
    } else {
      // Do not render the previous thread's Task while the new thread hydrates.
      commit({ type: "reset" });
      void hydrate(threadId);
    }
    return () => {
      mountedRef.current = false;
      generationRef.current += 1;
      lookupRef.current?.abort();
      stopStream();
    };
  }, [commit, hydrate, stopStream, threadId]);

  const syncTask = useCallback((task: Task) => {
    commit({ type: "snapshot.received", task });
    if (!isTaskTerminal(task.status)) connect(task, stateRef.current.projection.lastSequence);
  }, [commit, connect]);

  const answerClarification = useCallback(async (runId: string, inputId: string, answer: string, skip: boolean, reference?: MessageReferencePart) => {
    const task = stateRef.current.projection.task;
    if (!task?.clarifications?.some(item => item.id === inputId && item.run_id === runId && item.status === "pending")) {
      throw new Error("This question is closed");
    }
    const generation = generationRef.current;
    const isCurrent = () => generation === generationRef.current && mountedRef.current && stateRef.current.projection.task?.id === task.id;
    try {
      await alcuinApi.answerInput(runId, inputId, answer, skip, reference);
    } finally {
      if (isCurrent()) {
        try {
          const snapshot = await alcuinApi.getTask(task.id);
          if (isCurrent()) syncTask(snapshot);
        } catch {
          // The Task stream also reconciles this receipt and its step status.
        }
      }
    }
  }, [syncTask]);

  const decideApproval = useCallback(async (runId: string, approvalId: string, decision: "approved" | "denied", note?: string) => {
    const task = stateRef.current.projection.task;
    const action = task?.approvals?.find(item => item.id === approvalId && item.run_id === runId);
    if (!task || task.status !== "waiting_for_approval" || action?.state !== "pending" || action.step_id !== task.current_step_id) {
      throw new Error("This action is no longer waiting for permission");
    }
    if (decisionRef.current?.taskId === task.id) return;
    const request = { taskId: task.id, approvalId };
    decisionRef.current = request;
    setDecidingTaskId(task.id);
    const generation = generationRef.current;
    const isCurrent = () => generationRef.current === generation && mountedRef.current && stateRef.current.projection.task?.id === task.id;
    try {
      await alcuinApi.decideApproval(runId, approvalId, decision, note);
    } finally {
      try {
        if (isCurrent()) {
          const snapshot = await alcuinApi.getTask(task.id);
          if (isCurrent()) syncTask(snapshot);
        }
      } catch {
        // A committed decision and its execution receipt are also reconciled by the Task stream.
      } finally {
        if (decisionRef.current === request) {
          decisionRef.current = null;
          if (mountedRef.current) setDecidingTaskId(null);
        }
      }
    }
  }, [syncTask]);

  const sendCommand = useCallback(async (
    command: TaskControlCommand,
    stepId?: string,
    message?: string,
    expectedTaskId?: string,
  ) => {
    const task = stateRef.current.projection.task;
    if (!task) throw new Error("Task is unavailable");
    if (expectedTaskId && task.id !== expectedTaskId) throw new DOMException("Task changed", "AbortError");
    const generation = generationRef.current;
    const isCurrent = () => mountedRef.current && generation === generationRef.current && stateRef.current.projection.task?.id === task.id;
    const assertCurrent = () => { if (!isCurrent()) throw new DOMException("Task changed", "AbortError"); };
    if (stateRef.current.pendingCommands.length > 0) throw new Error("A Task command is already in progress");
    const commandId = `task:${task.id}:${command}:${crypto.randomUUID()}`;
    commit({ type: "command.requested", pending: { id: commandId, command } });
    try {
      // Task Events intentionally do not expose CAS revisions. Refresh the
      // canonical resource at the command boundary so a long-running Task does
      // not issue controls with the revision from its initial snapshot.
      const canonical = await alcuinApi.getTask(task.id);
      assertCurrent();
      commit({ type: "snapshot.received", task: canonical });
      const snapshot = await alcuinApi.commandTask(canonical.id, {
        command,
        idempotency_key: commandId,
        expected_revision: canonical.revision,
        expected_status: canonical.status,
        ...(stepId ? { step_id: stepId } : {}),
        ...(message?.trim() ? { message: message.trim() } : {}),
      });
      assertCurrent();
      commit({ type: "snapshot.received", task: snapshot });
      commit({ type: "command.acknowledged", commandId });
      if (!isTaskTerminal(snapshot.status)) connect(snapshot, stateRef.current.projection.lastSequence);
      return snapshot;
    } catch (error) {
      if (!isCurrent()) throw error;
      try {
        const latest = await alcuinApi.getTask(task.id);
        assertCurrent();
        commit({ type: "snapshot.received", task: latest });
      } catch {
        // The command error remains the most actionable message.
      }
      if (!isCurrent()) throw error;
      commit({
        type: "command.failed",
        commandId,
        message: error instanceof Error ? error.message : "Task command failed",
      });
      throw error;
    }
  }, [commit, connect]);

  const submitGuidance = useCallback(async (request: { message: string; target: GuidanceTarget | null; onAccepted?: () => void } | { interventionId: string }) => {
    const task = stateRef.current.projection.task;
    if (!task || task.id !== state.projection.task?.id || !mountedRef.current) throw new DOMException("Task changed", "AbortError");
    const generation = generationRef.current;
    const isCurrent = () => mountedRef.current && generation === generationRef.current && stateRef.current.projection.task?.id === task.id;
    const assertCurrent = () => { if (!isCurrent()) throw new DOMException("Task changed", "AbortError"); };
    if (stateRef.current.pendingCommands.length > 0) throw new Error("A Task command is already in progress");
    const command = "interventionId" in request ? "withdraw" : interventionCommandForStatus(task.status);
    if (!command) throw new Error("This Task cannot accept guidance at its current boundary");
    const commandId = `task:${task.id}:${command}:${crypto.randomUUID()}`;
    commit({ type: "command.requested", pending: { id: commandId, command } });
    try {
      const canonical = await alcuinApi.getTask(task.id);
      assertCurrent();
      if (canonical.id !== task.id) throw new DOMException("Task changed", "AbortError");
      commit({ type: "snapshot.received", task: canonical });
      let payload: TaskCommand;
      if ("interventionId" in request) {
        payload = withdrawalCommand(canonical, request.interventionId, commandId);
      } else {
        const canonicalCommand = interventionCommandForStatus(canonical.status);
        if (!canonicalCommand) throw new Error("This Task cannot accept guidance at its current boundary");
        const target = request.target;
        if (target && (canonical.id !== target.taskId || !guidanceDestinations(canonical)
          .some(({ step, reserved }) => !reserved && step.id === target.stepId))) {
          throw new Error("guidance-unavailable");
        }
        payload = {
          command: canonicalCommand,
          ...(target ? { requested_step_id: target.stepId } : {}),
          idempotency_key: commandId,
          expected_revision: canonical.revision,
          expected_status: canonical.status,
          message: request.message,
        };
      }
      const snapshot = await alcuinApi.commandTask(canonical.id, payload);
      if ("message" in request) request.onAccepted?.();
      assertCurrent();
      commit({ type: "snapshot.received", task: snapshot });
      commit({ type: "command.acknowledged", commandId });
      return snapshot;
    } catch (error) {
      if (!isCurrent()) throw error;
      try {
        const latest = await alcuinApi.getTask(task.id);
        assertCurrent();
        commit({ type: "snapshot.received", task: latest });
      } catch {
        // Preserve the original intervention failure.
      }
      if (!isCurrent()) throw error;
      commit({
        type: "command.failed",
        commandId,
        message: command === "withdraw" ? "withdraw-failed" : "guidance-failed",
      });
      throw error;
    }
  }, [commit, state.projection.task?.id]);

  const intervene = useCallback(async (message: string, target: GuidanceTarget | null, onAccepted?: () => void) => {
    const value = message.trim();
    if (!stateRef.current.projection.task || !value) return null;
    return submitGuidance({ message: value, target, onAccepted });
  }, [submitGuidance]);

  const withdrawGuidance = useCallback((interventionId: string) =>
    submitGuidance({ interventionId }), [submitGuidance]);

  const createTask = useCallback(async (
    payload: TaskCreate,
    onAccepted?: () => void,
  ) => {
    const value = payload.goal.trim();
    if (!value) throw new Error("Task goal is required");
    if (creatingRef.current) throw new Error("A Task is already being created");
    creatingRef.current = true;
    const origin = scopeRef.current;
    try {
      const thread = await ensureThread();
      const assertCurrent = () => {
        const current = scopeRef.current;
        const sameScope = current === origin && (origin.threadId === null || origin.threadId === thread.id);
        const createdThreadHandoff = origin.threadId === null && current.revision === origin.revision + 1 && current.threadId === thread.id;
        if (!mountedRef.current || (!sameScope && !createdThreadHandoff)) throw new DOMException("Conversation changed", "AbortError");
      };
      assertCurrent();
      const title = value.split(/\r?\n/, 1)[0]!.slice(0, 160);
      const steps = payload.steps?.map(({ title, description }) => ({ title, description }));
      const result = await alcuinApi.submitTask(thread.id, {
        ...payload, goal: value, steps: steps ?? [{ title, description: value }],
      });
      if (result.task.thread_id !== thread.id || result.task.workspace_id !== thread.workspace_id) {
        throw new Error("Task belongs to a different conversation");
      }
      onAccepted?.();
      assertCurrent();
      generationRef.current += 1;
      stopStream();
      commit({ type: "hydrate.completed", task: result.task });
      if (!isTaskTerminal(result.task.status)) connect(result.task, 0);
      return result;
    } finally { creatingRef.current = false; }
  }, [commit, connect, ensureThread, stopStream]);

  const beginPlanEdit = useCallback(() => commit({ type: "plan.edit.started" }), [commit]);
  const changePlanDraft = useCallback((draft: TaskPlanDraft) => commit({ type: "plan.edit.changed", draft }), [commit]);
  const cancelPlanEdit = useCallback(() => commit({ type: "plan.edit.cancelled" }), [commit]);
  const savePlan = useCallback(async () => {
    const task = stateRef.current.projection.task;
    const draft = stateRef.current.planDraft;
    if (!task || !draft) return null;
    const generation = generationRef.current;
    const isCurrent = () => mountedRef.current && generation === generationRef.current && stateRef.current.projection.task?.id === task.id;
    const assertCurrent = () => { if (!isCurrent()) throw new DOMException("Task changed", "AbortError"); };
    commit({ type: "plan.save.started" });
    try {
      const canonical = await alcuinApi.getTask(task.id);
      assertCurrent();
      commit({ type: "snapshot.received", task: canonical });
      const snapshot = await alcuinApi.updateTaskPlan(canonical.id, {
        expected_revision: canonical.revision,
        goal: draft.goal.trim(),
        steps: draft.steps.map((step) => ({
          title: step.title.trim(),
          ...(step.description.trim() ? { description: step.description.trim() } : {}),
        })),
      });
      assertCurrent();
      commit({ type: "plan.save.completed", task: snapshot });
      return snapshot;
    } catch (error) {
      if (!isCurrent()) throw error;
      try {
        const latest = await alcuinApi.getTask(task.id);
        assertCurrent();
        commit({ type: "snapshot.received", task: latest });
      } catch {
        // Keep the draft intact when refresh also fails.
      }
      if (!isCurrent()) throw error;
      commit({
        type: "plan.save.failed",
        message: error instanceof Error ? error.message : "Unable to save Task plan",
      });
      throw error;
    }
  }, [commit]);

  const refresh = useCallback(async () => {
    if (threadId) return hydrate(threadId);
  }, [hydrate, threadId]);

  const selectStep = useCallback((stepId: string) => commit({ type: "step.selected", stepId }), [commit]);
  const task = state.projection.task;
  const activeTask = task && !isTaskTerminal(task.status) ? task : null;
  return {
    state,
    task,
    activeTask,
    busy: state.phase === "loading" || state.planSaving || state.pendingCommands.length > 0,
    createTask,
    sendCommand,
    intervene,
    withdrawGuidance,
    beginPlanEdit,
    changePlanDraft,
    cancelPlanEdit,
    savePlan,
    selectStep,
    clearError: () => commit({ type: "error.cleared" }),
    refresh,
    syncTask,
    answerClarification,
    decideApproval,
    decidingApproval: decidingTaskId !== null && decidingTaskId === task?.id,
  };
}

export function interventionCommandForStatus(status: TaskStatus): "steer" | "queue" | null {
  if (status === "running" || status === "waiting_for_approval" || status === "waiting_for_user") return "steer";
  if (status === "pause_requested" || status === "paused") return "queue";
  return null;
}

export type TaskSessionController = ReturnType<typeof useTaskSession>;
