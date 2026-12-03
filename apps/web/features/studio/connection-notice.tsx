"use client";

import { LoaderCircle, RefreshCw, WifiOff } from "lucide-react";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./connection-notice.module.css";

export function ConnectionNotice({ phase, onRetry }: {
  phase: "reconnecting" | "disconnected" | "history";
  onRetry: () => void;
}) {
  const zh = useI18n().locale === "zh";
  const pending = phase === "reconnecting";
  const history = phase === "history";
  const title = history ? (zh ? "暂时无法打开对话" : "Couldn’t open this conversation")
    : pending ? (zh ? "正在重新连接…" : "Reconnecting…") : (zh ? "实时更新已断开" : "Live updates disconnected");
  const action = history ? (zh ? "重新加载" : "Try again") : (zh ? "重新连接" : "Reconnect");
  return <div className={styles.notice} data-history={history || undefined}>
    {pending ? <LoaderCircle size={16} className={styles.spinner} aria-hidden /> : <WifiOff size={16} aria-hidden />}
    <span role="status">{title}</span>
    {!pending && <button type="button" onClick={onRetry}><RefreshCw size={13} aria-hidden />{action}</button>}
  </div>;
}
