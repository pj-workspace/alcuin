"use client";

import type { MessageReferencePart, TaskStepOrigin } from "@alcuin/contracts";
import { createContext, useContext } from "react";

export const TaskQuoteContext = createContext<{
  threadId: string;
  origins: ReadonlyMap<string, TaskStepOrigin>;
  view(part: MessageReferencePart, trigger: HTMLButtonElement): void;
} | null>(null);

export function useTaskQuote(part?: MessageReferencePart | null) {
  const tasks = useContext(TaskQuoteContext);
  if (!tasks || part?.role !== "assistant" || part.thread_id !== tasks.threadId) return null;
  const origin = tasks.origins.get(part.run_id);
  if (!origin) return null;
  return { origin, view: (trigger: HTMLButtonElement) => tasks.view(part, trigger) };
}
