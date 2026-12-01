"use client";

import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { AlcuinApiError } from "@alcuin/sdk";
import { alcuinApi } from "@/shared/lib/api";
import type { CanvasCitationHandle } from "../citations/canvas-citation-position";

import type { TaskCanvasTab } from "./task-canvas";

type Departure = {
  scope: string;
  trigger: HTMLButtonElement;
  artifactId: string;
  stepId: string;
  offset: number;
  tab: TaskCanvasTab;
};

export function useTaskDocumentNavigation({ workspaceId, threadId, taskId, readingTask, documentHandle, panel, zh,
  showDocument, showTask, notify }: {
  workspaceId: string; threadId?: string | null; taskId?: string; readingTask: boolean; zh: boolean;
  documentHandle: RefObject<CanvasCitationHandle | null>; panel: RefObject<HTMLDivElement | null>;
  showDocument(): void; showTask(tab: TaskCanvasTab, stepId: string): void; notify(message: string): void;
}) {
  const scope = JSON.stringify([workspaceId, threadId, taskId]);
  const request = useRef<AbortController | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [departure, setDeparture] = useState<Departure | null>(null);
  useLayoutEffect(() => {
    setOpeningId(null);
    return () => { request.current?.abort(); request.current = null; };
  }, [scope, readingTask]);
  useLayoutEffect(() => { setDeparture(null); }, [scope]);

  async function open(artifactId: string, trigger: HTMLButtonElement) {
    const surface = trigger.closest<HTMLElement>("[data-task-canvas]");
    const body = trigger.closest<HTMLElement>(".task-canvas-body");
    if (!readingTask || !taskId || !threadId || !body || surface?.dataset.taskId !== taskId) return;
    const tab = body.dataset.taskTab;
    if (tab !== "plan" && tab !== "result" && tab !== "evidence") return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpeningId(artifactId);
    const visible = () => !controller.signal.aborted && trigger.isConnected && trigger.getClientRects().length > 0
      && !trigger.closest('[inert], [aria-hidden="true"]');
    try {
      const resource = await alcuinApi.getArtifact(artifactId, controller.signal);
      if (!visible()) return;
      if (resource.id !== artifactId || resource.workspace_id !== workspaceId || resource.thread_id !== threadId) {
        notify(zh ? "这份文档已不可用。" : "This document is unavailable.");
        return;
      }
      const start: Departure = { scope, trigger, artifactId, stepId: trigger.dataset.stepId ?? "",
        tab,
        offset: trigger.getBoundingClientRect().top - body.getBoundingClientRect().top };
      const selected = flushSync(() => {
        const outcome = documentHandle.current?.openTaskDocument(resource) ?? "missing";
        if (outcome !== "missing") { setDeparture(start); showDocument(); }
        return outcome;
      });
      if (selected === "missing") {
        notify(zh ? "这份文档已不可用。" : "This document is unavailable.");
        return;
      }
      const documentPanel = panel.current;
      documentPanel?.scrollTo({ top: 0, behavior: "instant" });
      (documentPanel?.querySelector<HTMLElement>("[data-document-heading]") ?? documentPanel)?.focus({ preventScroll: true });
      if (selected === "editing") notify(zh ? "先保存或保留当前草稿，再返回任务打开另一份文档。" : "Save or keep the open draft, then return to the task to open the other document.");
    } catch (error) {
      if (!visible()) return;
      const unavailable = error instanceof AlcuinApiError && [403, 404].includes(error.status);
      notify(unavailable ? (zh ? "这份文档已不可用。" : "This document is unavailable.")
        : (zh ? "文档加载失败，点文档可重试。" : "Couldn’t load the document. Select it to try again."));
    } finally {
      if (request.current === controller) { request.current = null; setOpeningId(null); }
    }
  }

  function back() {
    if (!departure || departure.scope !== scope || !taskId) return;
    const { trigger, offset, artifactId, stepId, tab } = departure;
    flushSync(() => {
      showTask(tab, stepId);
      setDeparture(null);
    });
    const task = document.querySelector<HTMLElement>(`[data-task-canvas][data-task-id="${CSS.escape(taskId)}"]`);
    const target = task?.contains(trigger) ? trigger : task?.querySelector<HTMLButtonElement>(
      `.task-artifact-open[data-artifact-id="${CSS.escape(artifactId)}"][data-step-id="${CSS.escape(stepId)}"]`);
    const body = target?.closest<HTMLElement>(".task-canvas-body");
    const focusTarget = target && body && target.getClientRects().length
      ? target : task?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!focusTarget) return;
    if (focusTarget !== target) notify(zh ? "已返回任务。原文档入口已随计划更新。" : "Back in the task. The plan has changed since you opened the document.");
    if (focusTarget === target && body) body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top - offset;
    focusTarget.focus({ preventScroll: true });
  }
  const clear = useCallback(() => setDeparture(null), []);
  return { open, back, openingId, hasOrigin: Boolean(departure && departure.scope === scope), clear };
}
