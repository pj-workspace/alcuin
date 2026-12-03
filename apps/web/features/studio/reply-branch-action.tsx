"use client";

import { AlcuinApiError } from "@alcuin/sdk";
import type { Thread } from "@alcuin/contracts";
import { GitBranch } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./reply-more-actions.module.css";

export const BranchNavigationContext = createContext<((thread: Thread) => void) | null>(null);

// Keep the same intent across reloads if the server committed before the response arrived.
const uncertainRequests = new Map<string, string>();
function requestKey(scope: string) {
  let key = uncertainRequests.get(scope);
  try { key ??= sessionStorage.getItem(scope) ?? undefined; } catch { /* storage may be unavailable */ }
  key ??= crypto.randomUUID();
  uncertainRequests.set(scope, key);
  try { sessionStorage.setItem(scope, key); } catch { /* keep the in-memory copy */ }
  return key;
}

function forgetKey(scope: string) {
  uncertainRequests.delete(scope);
  try { sessionStorage.removeItem(scope); } catch { /* storage may be unavailable */ }
}

export function ReplyBranchAction({ threadId, runId }: { threadId: string; runId: string }) {
  const navigate = useContext(BranchNavigationContext);
  const { locale } = useI18n();
  const zh = locale === "zh";
  const [phase, setPhase] = useState<"idle" | "busy" | "failed" | "unavailable">("idle");
  const busy = useRef(false);
  const element = useRef<HTMLButtonElement>(null);
  const current = useRef(true);
  useEffect(() => {
    current.current = true;
    return () => { current.current = false; };
  }, []);
  if (!navigate) return null;
  async function branch() {
    if (busy.current || !navigate) return;
    busy.current = true;
    setPhase("busy");
    const scope = "alcuin.branch." + JSON.stringify([threadId, runId]);
    try {
      const thread = await alcuinApi.branchThread(threadId, { run_id: runId, request_id: requestKey(scope) });
      if (current.current) setPhase("idle");
      if (current.current && element.current?.isConnected && !element.current.closest("[hidden]")) {
        forgetKey(scope);
        navigate(thread);
      }
    } catch (error) {
      if (current.current) {
        const unavailable = error instanceof AlcuinApiError && [403, 404, 409, 422].includes(error.status);
        setPhase(unavailable ? "unavailable" : "failed");
      }
    } finally { busy.current = false; }
  }
  const label = phase === "busy" ? (zh ? "正在另开对话…" : "Opening branch…") :
    phase === "failed" ? (zh ? "重试另开对话" : "Retry branch") : (zh ? "从这里另开对话" : "Branch from here");
  return <>
    <button type="button" className={styles.branchAction} ref={element} aria-disabled={phase === "busy"} onClick={() => void branch()}>
      <GitBranch size={15} aria-hidden />{label}
    </button>
    {(phase === "failed" || phase === "unavailable") && <span className={styles.branchError} role="alert">
      {phase === "unavailable" ? (zh ? "这条回复暂时无法另开对话。" : "This reply is unavailable for branching.") :
        (zh ? "未能确认新对话是否已创建。可以安全重试。" : "Couldn’t confirm the new conversation. You can safely retry.")}
    </span>}
  </>;
}
