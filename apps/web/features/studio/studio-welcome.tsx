"use client";

import { ArrowRight, ArrowUpLeft, BookOpen, Globe, History, ListChecks, PenLine } from "lucide-react";
import Link from "next/link";

import { useI18n } from "@/shared/lib/i18n";
import { AgentPresenceOrb } from "./agent-presence-orb";
import styles from "./studio-entry.module.css";

// Older workspaces already have this starter stored in an immutable definition.
const legacyStarter = [
  "Summarize the context shared by this host",
  "Turn these notes into a concise working document",
  "What capabilities are currently available to you?",
];

export function StudioWelcome({ assistantName }: { assistantName?: string }) {
  const { locale } = useI18n();

  return (
    <div className={styles.welcome}>
      <AgentPresenceOrb state="weaving" size={42} />
      <h2>{assistantName || (locale === "zh" ? "今天想做点什么？" : "What would you like to do?")}</h2>
    </div>
  );
}

export function ConversationStarters({ prompts, active, disabled, resumeChat, onSelect, onReadFile, onSearch }: {
  prompts: string[];
  active: boolean;
  disabled: boolean;
  resumeChat?: { id: string; title: string };
  onSelect: (prompt: string, plan: boolean) => void;
  onReadFile: () => void;
  onSearch?: () => void;
}) {
  const { locale } = useI18n();
  const zh = locale === "zh";
  const configured = [...new Set(prompts.filter(prompt => prompt.trim()))];
  const originalStarter = configured.length === legacyStarter.length
    && configured.every((prompt, i) => prompt === legacyStarter[i]);
  const choices = configured.length && !originalStarter
    ? configured.slice(0, 3).map(prompt => ({ title: prompt, icon: ArrowUpLeft, choose: () => onSelect(prompt, false) }))
    : [
        { icon: PenLine, title: zh ? "起草文稿" : "Draft a document", choose: () => onSelect(zh ? "我想写一份" : "Help me write ", false) },
        { icon: BookOpen, title: zh ? "读一份文件" : "Read a file", choose: onReadFile },
        ...(onSearch ? [{ icon: Globe, title: zh ? "查找资料" : "Research a topic", choose: onSearch }] : []),
        { icon: ListChecks, title: zh ? "制定计划" : "Make a plan", choose: () => onSelect(zh ? "帮我把下面的目标拆成可执行的步骤。\n\n" : "Help me turn the following goal into actionable steps.\n\n", true) },
      ];
  return (
    <div className={styles.shortcuts} data-inactive={!active || undefined} aria-hidden={!active} inert={!active}>
      <div className={styles.starters} role="group" aria-label={zh ? "从这里开始" : "Conversation starters"}>
        {choices.map(({ icon: Icon, title, choose }) => (
          <button key={title} type="button" disabled={disabled} title={title} onClick={choose}>
            <Icon size={15} strokeWidth={1.65} aria-hidden /><span>{title}</span>
          </button>
        ))}
      </div>
      {resumeChat && <Link className={styles.resume} href={{ pathname: "/studio", query: { thread: resumeChat.id } }}>
        <History size={15} aria-hidden /><span>{zh ? "继续上次对话" : "Resume last chat"}</span>
        <strong>{resumeChat.title}</strong><ArrowRight size={15} aria-hidden />
      </Link>}
    </div>
  );
}
