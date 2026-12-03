"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowRight, ChevronDown, X } from "lucide-react";
import type { Agent, AgentDefinition } from "@alcuin/contracts";
import { AlcuinApiError } from "@alcuin/sdk";

import { alcuinApi } from "@/shared/lib/api";
import { useI18n } from "@/shared/lib/i18n";
import styles from "./new-assistant-dialog.module.css";

const DEFAULT_AGENT_INSTRUCTIONS = "You are a helpful, domain-neutral agent. Use only explicitly bound capabilities and follow the configured approval policies.";

function slugFromName(name: string, fallback: string) {
  const normalized = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const slug = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!slug) return fallback;
  return /^[a-z]/.test(slug) && slug.length >= 3 ? slug : `agent-${slug}`.slice(0, 64);
}

function newAgentDefinition(name: string, description: string, instructions: string, model: AgentDefinition["model"]): AgentDefinition {
  return {
    schema_version: "2026-08-28",
    identity: { name, description, icon: "spark" },
    instructions,
    model,
    extensions: [],
    tools: [],
    knowledge: [],
    skills: [],
    rules: [],
    runtime: { adapter: "langgraph-react", max_steps: 8 },
    policies: { mutating_tools: "ask", external_side_effects: "ask" },
    context_policy: { accepted: ["page", "record", "selection"], max_bytes: 16_384 },
    output_schema: { type: "artifact", format: "markdown" },
    starter_prompts: [],
  };
}

export function NewAssistantDialog({ agents, model, onClose, onCreated }: {
  agents: Agent[];
  model: AgentDefinition["model"];
  onClose: () => void;
  onCreated: (agent: Agent) => void;
}) {
  const { locale, t } = useI18n();
  const zh = locale === "zh";
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [guidance, setGuidance] = useState("");
  const [description, setDescription] = useState("");
  const [customSlug, setCustomSlug] = useState<string | null>(null);
  const [fallbackSlug] = useState(() => `assistant-${crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0")}`);
  const suggested = slugFromName(name, fallbackSlug);
  const slug = customSlug ?? (agents.some(agent => agent.slug === suggested) ? fallbackSlug : suggested);
  const nameValid = Array.from(name.trim()).length >= 2;
  const slugValid = /^[a-z][a-z0-9-]{2,63}$/.test(slug);

  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    nameField.current?.focus({ preventScroll: true });
    return () => {
      node?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !nameValid || !slugValid) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const instructions = [t(DEFAULT_AGENT_INSTRUCTIONS), guidance.trim()].filter(Boolean).join("\n\n");
      const agent = await alcuinApi.createAgent(slug, newAgentDefinition(name.trim(), description.trim(), instructions, model));
      onCreated(agent);
    } catch (reason) {
      setError(reason instanceof AlcuinApiError && reason.status === 409
        ? (zh ? "标识已被使用，可以在更多选项中修改。" : "This identifier is taken. Change it in More options.")
        : (zh ? "暂时无法保存助手。请重试。" : "Couldn’t save your assistant. Try again."));
      submitting.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="new-assistant-title"
    onCancel={event => { event.preventDefault(); if (!submitting.current) onClose(); }}>
    <form className={styles.form} onSubmit={create}>
      <header>
        <h2 id="new-assistant-title">{zh ? "新建助手" : "New assistant"}</h2>
        <button type="button" className={styles.close} aria-label={t("Close")} disabled={busy} onClick={onClose}><X size={18} /></button>
      </header>
      <label>{zh ? "助手名称" : "Assistant name"}<input ref={nameField} required minLength={2} maxLength={80} value={name}
        onChange={event => setName(event.target.value)} placeholder={zh ? "例如，写作搭档" : "e.g. Writing partner"} /></label>
      <label>{zh ? "希望它怎样帮你？" : "How should it help?"}<small>{zh ? "选填" : "Optional"}</small>
        <textarea value={guidance} maxLength={19500} rows={3} onChange={event => setGuidance(event.target.value)}
          placeholder={zh ? "例如，帮我改稿时，保留我的语气，并标出需要查证的说法。" : "When editing my drafts, keep my voice and flag claims that need a source."} /></label>
      <details className={styles.options}>
        <summary><ChevronDown size={15} />{zh ? "更多选项" : "More options"}</summary>
        <label>{t("Description")}<input value={description} maxLength={400} onChange={event => setDescription(event.target.value)} /></label>
        <label>{zh ? "助手标识" : "Assistant identifier"}<input value={slug} maxLength={64} spellCheck={false}
          pattern="[a-z][a-z0-9\-]{2,63}" onChange={event => setCustomSlug(event.target.value.toLowerCase())} />
          {!slugValid && <small>{t("Lowercase letters, numbers, and hyphens. This identifier is stable after creation.")}</small>}</label>
      </details>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="button secondary" disabled={busy} onClick={onClose}>{t("Cancel")}</button>
        <button type="submit" className="button dark" disabled={busy || !nameValid || !slugValid}>
          {busy ? t("Saving…") : (zh ? "保存并开始对话" : "Save and start chatting")}
          {busy ? <span className="micro-loader" /> : <ArrowRight size={16} aria-hidden />}
        </button>
      </footer>
    </form>
  </dialog>;
}
