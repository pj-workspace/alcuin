"use client";

import { ArrowUpRight, MessageSquare, Plus, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type ComponentProps } from "react";
import type { StudioAssistant } from "@alcuin/contracts";
import { alcuinApi } from "@/shared/lib/api";
import { AlcuinMark } from "@/shared/components/alcuin-mark";
import { useI18n } from "@/shared/lib/i18n";
import { AgentBuilderView } from "./agent-builder-view";
import styles from "./agents-view.module.css";

export function AgentsView(props: Omit<ComponentProps<typeof AgentBuilderView>, "agent"> & {defaultPreview?: StudioAssistant | null}) {
  const { agents, onCreateAgent } = props;
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState(false);
  const editIds = useSearchParams().getAll("edit");
  const { locale } = useI18n();
  const zh = locale === "zh";
  const title = zh ? "助手" : "Assistants";

  if (editIds.length) {
    const agent = editIds.length === 1 && agents.find(item => item.id === editIds[0]);
    if (agent) return <AgentBuilderView key={agent.id} agent={agent} {...props} />;
    return <div className={styles.surface}><section className={styles.content}>
      <h1>{zh ? "无法打开这个助手" : "Assistant unavailable"}</h1>
      <Link className="button secondary" href="/agents">{zh ? "返回助手列表" : "Back to assistants"}</Link>
    </section></div>;
  }

  const first = agents.find(agent => agent.is_chat_default);
  const ordered = first ? [first, ...agents.filter(agent => agent !== first)] : agents;
  return <div className={styles.surface}><section className={styles.content} aria-labelledby="assistants-title">
    <header className={styles.header}>
      <h1 id="assistants-title">{title}</h1>
      <button className="button secondary" type="button" onClick={event => { event.currentTarget.focus(); onCreateAgent(); }}><Plus size={15} aria-hidden />{zh ? "新建助手" : "New assistant"}</button>
    </header>
    <ul className={styles.list}>
      {props.defaultPreview && !first && <li className={styles.row}>
        <Link className={styles.chat} href="/studio?thread=new">
          <span className={styles.icon}><AlcuinMark size={23} /></span>
          <span className={styles.identity}><strong>Alcuin</strong></span>
          <ArrowUpRight className={styles.arrow} size={16} aria-hidden />
        </Link>
        <button className={styles.edit} type="button" disabled={preparing} aria-label={zh ? "自定义Alcuin" : "Customize Alcuin"}
          onClick={async () => {
            setPreparing(true); setError(false);
            try {
              const agent = await alcuinApi.ensureChatAgent();
              await props.onChanged();
              props.onSelectAgent(agent.id);
            } catch { setError(true); }
            finally { setPreparing(false); }
          }}><SlidersHorizontal size={16} aria-hidden /></button>
      </li>}
      {ordered.map(agent => {
        // Older workspaces retain the original built-in starter in their saved definitions.
        const stock = agent.is_chat_default && agent.name === "Alcuin Starter";
        const name = stock ? "Alcuin" : agent.name;
        const description = stock && agent.description === "A quiet, extensible Agent ready for your own context and capabilities."
          ? (zh ? "提问、撰写，或一起梳理材料。" : "Ask a question, write together, or work through your files.")
          : agent.description;
        const editLabel = zh ? `自定义${name}` : `Customize ${name}`;
        return <li key={agent.id} className={styles.row}>
          <Link className={styles.chat} href={{ pathname: "/studio", query: { thread: "new", agent: agent.id } }} aria-label={zh ? `与${name}对话` : `Chat with ${name}`}>
            <span className={styles.icon}>{agent.is_chat_default ? <AlcuinMark size={23} /> : <MessageSquare size={19} aria-hidden />}</span>
            <span className={styles.identity}><strong>{name}</strong>{description && <span>{description}</span>}</span>
            <ArrowUpRight className={styles.arrow} size={16} aria-hidden />
          </Link>
          <Link className={styles.edit} href={{ pathname: "/agents", query: { edit: agent.id } }} aria-label={editLabel} title={editLabel}>
            <SlidersHorizontal size={16} aria-hidden />
          </Link>
        </li>;
      })}
    </ul>
    {error && <p role="alert">{zh ? "暂时无法打开助手设置，请重试。" : "Couldn’t open assistant settings. Try again."}</p>}
    {ordered.length === 0 && !props.defaultPreview && <Link className="button dark" href="/studio?thread=new">{zh ? "开始对话" : "Start a conversation"}</Link>}
  </section></div>;
}
