"use client";

import type { ExecutionEvent } from "@alcuin/contracts";
import { BookOpen, Check, ChevronRight, CircleAlert, FileText, MessageSquare, Wrench } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./conversation-activity.module.css";

const labels: Record<string, [string, string]> = {
  "run.started": ["开始处理提问", "Started working on your request"],
  "context.compaction.started": ["开始整理较早的对话", "Started summarizing earlier messages"],
  "context.compaction.completed": ["已整理较早的对话", "Summarized earlier messages"],
  "context.compaction.failed": ["未能整理较早的对话", "Couldn’t summarize earlier messages"],
  "context.assembled": ["已准备对话上下文", "Prepared the conversation context"],
  "reasoning.delta": ["开始思考", "Started thinking"],
  "message.delta": ["开始撰写回复", "Started writing the reply"],
  "tool.requested": ["发起工具调用", "Requested a tool"],
  "tool.completed": ["收到工具结果", "Received a tool result"],
  "approval.required": ["请你确认操作", "Asked for your approval"],
  "approval.decided": ["已记录你的决定", "Recorded your decision"],
  "input.required": ["请你补充信息", "Asked a follow-up question"],
  "input.answered": ["已记录你的回应", "Recorded your response"],
  "artifact.updated": ["更新了画布内容", "Updated the canvas"],
  "citation.created": ["添加了一条引用", "Added a source"],
  "run.completed": ["完成这次回复", "Finished the reply"],
  "run.failed": ["这次回复未能完成", "Couldn’t finish the reply"],
  "run.cancel_requested": ["收到停止请求", "Received the stop request"],
  "run.cancelled": ["已停止回复", "Stopped the reply"],
};

function steps(events: ExecutionEvent[]) {
  const rows: { first: ExecutionEvent; last: ExecutionEvent }[] = [];
  for (const event of events) {
    const previous = rows.at(-1);
    if (previous && previous.first.type === event.type && previous.first.run_id === event.run_id
      && (event.type === "message.delta" || event.type === "reasoning.delta")) {
      previous.last = event;
    } else {
      rows.push({ first: event, last: event });
    }
  }
  return rows;
}

export function ConversationActivity({ events }: { events: ExecutionEvent[] }) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  if (!events.length) return <p className={styles.empty}>{zh ? "这轮对话还没有执行记录。" : "No activity has been recorded for this turn yet."}</p>;
  return <ol className={styles.list} aria-label={zh ? "本轮执行过程" : "Activity for this turn"}>
    {steps(events).map(({ first, last }) => {
      const label = labels[first.type]?.[zh ? 0 : 1] ?? (zh ? "记录了一项活动" : "Recorded an activity");
      const detail = first.type === "citation.created" ? first.payload.label
        : first.type.startsWith("tool.") ? first.payload.result_summary ?? first.payload.summary ?? first.payload.tool
        : undefined;
      const Icon = first.type.startsWith("tool.") ? Wrench
        : first.type.startsWith("input.") || first.type.startsWith("approval.") ? MessageSquare
        : first.type === "citation.created" ? BookOpen : first.type === "artifact.updated" ? FileText
        : first.type === "run.completed" ? Check : first.type === "run.failed" ? CircleAlert : null;
      return <li key={first.id} data-event={first.type}>
        <span className={styles.node} aria-hidden>{Icon && <Icon size={13} />}</span>
        <details>
          <summary><span className={styles.title}>{label}</span><time dateTime={first.timestamp}>{new Date(first.timestamp).toLocaleTimeString(zh ? "zh-CN" : "en", { hour: "2-digit", minute: "2-digit" })}</time><ChevronRight size={14} aria-hidden /></summary>
          {typeof detail === "string" && detail.trim() && <p>{detail}</p>}
          <code>{first.type} · #{first.sequence}{first !== last && `–${last.sequence}`}</code>
        </details>
      </li>;
    })}
  </ol>;
}
