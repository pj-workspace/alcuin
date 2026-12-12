import type { Thread } from "@alcuin/contracts";

/** Use local calendar boundaries, including when the clock changes for daylight saving. */
export function groupChatHistory(threads: Thread[], now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const groups: { period: "today" | "week" | "earlier"; threads: Thread[] }[] = [
    { period: "today", threads: [] }, { period: "week", threads: [] }, { period: "earlier", threads: [] },
  ];
  for (const thread of threads) {
    const lastActive = Date.parse(thread.updated_at ?? thread.created_at);
    groups[lastActive >= today ? 0 : lastActive >= week ? 1 : 2].threads.push(thread);
  }
  return groups.filter(group => group.threads.length);
}

/** Leave a full generation window after reclaiming a crashed 30-second lease. */
export function threadTitleWatchAction({ status, attempts, elapsedMs, recovered }: {
  status: NonNullable<Thread["title_status"]>;
  attempts: number;
  elapsedMs: number;
  recovered: boolean;
}): "stop" | "read" | "ensure" {
  if (status === "ready" || (status === "pending" && attempts >= 4) || elapsedMs >= 55_000) return "stop";
  return status === "generating" && elapsedMs >= 32_000 && !recovered ? "ensure" : "read";
}

export function threadTitleStatus(thread: Pick<Thread, "title" | "title_status">): NonNullable<Thread["title_status"]> {
  if (thread.title_status) return thread.title_status;
  return !thread.title.trim() || ["Working session", "New thread", "New agent thread", "新会话", "未命名会话"].includes(thread.title.trim()) ? "pending" : "ready";
}

export function threadTitleText(thread: Pick<Thread, "title" | "title_status" | "display_title" | "branch_origin">, locale: "en" | "zh", planLabel?: string | null): string {
  const status = threadTitleStatus(thread);
  if (status !== "ready" && thread.display_title?.trim()) return thread.display_title;
  if (status !== "ready" && thread.branch_origin) {
    const parent = thread.branch_origin.thread_title;
    if (parent) return locale === "zh" ? `从「${parent}」另开的对话` : `Branch of ${parent}`;
    return locale === "zh" ? "分支对话" : "Branched conversation";
  }
  if (status === "generating") return locale === "zh" ? "正在命名会话…" : "Naming conversation…";
  if (status === "pending") return planLabel || (locale === "zh" ? "新会话" : "New thread");
  return thread.title;
}

/** A naming refresh updates one identity only and never replaces message state. */
export function mergeThreadTitle(current: Thread, incoming: Thread): Thread {
  if (current.id !== incoming.id || current.workspace_id !== incoming.workspace_id) return current;
  const currentTime = Date.parse(current.updated_at ?? current.created_at);
  const incomingTime = Date.parse(incoming.updated_at ?? incoming.created_at);
  if (incomingTime < currentTime) return current;
  if (threadTitleStatus(current) === "ready" && threadTitleStatus(incoming) !== "ready") return current;
  if (current.title === incoming.title && current.title_status === incoming.title_status && (incoming.updated_at ?? current.updated_at) === current.updated_at) return current;
  const merged = { ...current, title: incoming.title, title_status: incoming.title_status, updated_at: incoming.updated_at ?? current.updated_at };
  if (threadTitleStatus(merged) === "ready") delete merged.display_title;
  return merged;
}
