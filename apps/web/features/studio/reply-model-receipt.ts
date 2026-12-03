import type { ExecutionEvent } from "@alcuin/contracts";
import { runProfileFromEvents } from "./run-profile-model.ts";

export function replyModelReceipt(runId: string, events: ExecutionEvent[]) {
  const own = events.filter(event => event.run_id === runId);
  const start = own.find(event => event.type === "run.started");
  const end = own.find(event => event.type === "run.completed");
  if (start?.payload.invocation === "requested_tool" || end?.payload.invocation === "requested_tool") return { kind: "tool" } as const;
  if (end?.payload.mode === "local_preview") return { kind: "preview" } as const;
  if (end?.payload.approval && (!end.payload.mode || end.payload.mode === "tool_receipt")) return { kind: "approval" } as const;
  if (end?.payload.mode === "tool_receipt") return { kind: "tool" } as const;
  if (end?.payload.mode === "provider" && start) return { kind: "provider", ...runProfileFromEvents([start]) } as const;
  return { kind: "unrecorded" } as const;
}
