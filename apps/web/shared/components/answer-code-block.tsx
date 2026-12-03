"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import type { ExtraProps } from "react-markdown";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./answer-code-block.module.css";

export function AnswerCodeBlock({ node, children, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const pre = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<"idle" | "copied" | "error">("idle");
  const code = node?.children[0];
  const classes = code?.type === "element" ? code.properties.className : undefined;
  const language = Array.isArray(classes) && classes.find(name => typeof name === "string" && name.startsWith("language-"));
  const label = status === "error" ? (zh ? "重试复制" : "Retry copy")
    : status === "copied" ? (zh ? "已复制" : "Copied") : (zh ? "复制代码" : "Copy code");

  useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2500);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    const text = pre.current?.textContent;
    if (text == null) return;
    try {
      await navigator.clipboard.writeText(text);
      setStatus("copied");
    } catch {
      setStatus("error");
    }
  }

  return <div className={styles.block}>
    <div className={styles.bar}>
      <span>{typeof language === "string" ? language.slice("language-".length) : zh ? "代码" : "Code"}</span>
      <button type="button" onClick={copy}>
        {status === "copied" ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        <span aria-live="polite">{label}</span>
      </button>
    </div>
    <pre {...props} ref={pre}>{children}</pre>
  </div>;
}
