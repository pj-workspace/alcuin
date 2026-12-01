"use client";

import type {
  AgentDefinition,
  BootstrapPayload,
  Rule,
  Skill,
  Thread,
  WorkspacePreferences,
} from "@alcuin/contracts";
import { AlcuinApiError, type ProviderStatus } from "@alcuin/sdk";
import {
  Blocks,
  Bot,
  Command,
  GalleryVerticalEnd,
  Languages,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings2,
  Sun,
  Workflow,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";

import { AgentBuilderView } from "@/features/agents";
import { AlcuinMark } from "@/shared/components/alcuin-mark";
import { EmbedView } from "@/features/embed";
import { ExtensionsView } from "@/features/extensions";
import { RunsView } from "@/features/runs";
import { StudioRouteReader, type StudioLocation } from "@/features/studio/studio-location";
import { StudioView } from "@/features/studio";
import { alcuinApi } from "@/shared/lib/api";
import { statusLabel, useI18n, type MessageKey } from "@/shared/lib/i18n";
import { rememberMessageMatch } from "@/features/studio/message-search-location";
import { WorkspaceSearch } from "./workspace-search";
import { ThreadTitle } from "./thread-title";
import { mergeThreadTitle, threadTitleStatus, threadTitleText } from "./thread-title-model";
import { useThreadTitle } from "./use-thread-title";

export type Surface = "studio" | "agents" | "extensions" | "runs" | "embed";

const nav = [
  { id: "studio", label: "Studio", icon: GalleryVerticalEnd },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "extensions", label: "Extensions", icon: Blocks },
  { id: "runs", label: "Runs", icon: Workflow },
] satisfies Array<{ id: Surface; label: MessageKey; icon: typeof Bot }>;

const DEFAULT_AGENT_INSTRUCTIONS = "You are a helpful, domain-neutral agent. Use only explicitly bound capabilities and follow the configured approval policies." satisfies MessageKey;

function slugFromName(name: string) {
  const normalized = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const slug = normalized.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  if (!slug) return "new-agent";
  return /^[a-z]/.test(slug) ? slug : `agent-${slug}`.slice(0, 64);
}

function newAgentDefinition(name: string, description: string, instructions: string): AgentDefinition {
  return {
    schema_version: "2026-08-28",
    identity: { name, description, icon: "spark" },
    instructions,
    model: {
      provider: "deepseek",
      model: "deepseek-v4-flash-vision-exp",
      credential_ref: "secret://workspace/deepseek-primary",
    },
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

export function Workbench({ surface }: { surface: Surface }) {
  const { locale, t, toggleLocale } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [messageDraftKey, setMessageDraftKey] = useState<string | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [commandKey, setCommandKey] = useState("Ctrl");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [requestedThread, setRequestedThread] = useState<string | null>();
  const [studioLocation, setStudioLocation] = useState<StudioLocation | null>(null);
  const readStudioRoute = useCallback((thread: string | null, location: StudioLocation | null) => {
    setRequestedThread(thread);
    setStudioLocation(location);
  }, []);
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
  const [creatingAgent, setCreatingAgent] = useState(false);
  const [createAgentError, setCreateAgentError] = useState<string | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [providerCatalogError, setProviderCatalogError] = useState<string | null>(null);
  const [customizationError, setCustomizationError] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preferences, setPreferences] = useState<WorkspacePreferences | null>(null);
  const [preferenceDraft, setPreferenceDraft] = useState("");
  const [preferenceState, setPreferenceState] = useState<"loading" | "saved" | "unsaved" | "saving" | "error">("loading");
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [slugTouched, setSlugTouched] = useState(false);
  const [agentForm, setAgentForm] = useState({
    name: "",
    slug: "",
    description: "",
    instructions: DEFAULT_AGENT_INSTRUCTIONS as string,
  });

  const acceptThreadTitle = useCallback((thread: Thread) => {
    setData((current) => {
      if (!current || current.workspace.id !== thread.workspace_id) return current;
      let changed = false;
      const threads = current.threads.map((item) => {
        const updated = mergeThreadTitle(item, thread);
        if (updated !== item) changed = true;
        return updated;
      });
      return changed ? { ...current, threads } : current;
    });
  }, []);
  const activeThread = data?.threads.find((thread) => thread.id === activeThreadId);
  const unlistedThreadId = surface === "studio" && data && studioLocation?.threadId === requestedThread
    && requestedThread && !data.threads.some(thread => thread.id === requestedThread) ? requestedThread : null;
  const [lookupFailure, setLookupFailure] = useState<{ id: string; missing: boolean } | null>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);

  // A search can find a conversation created in another tab since bootstrap.
  // Read its lightweight thread record before declaring the destination missing.
  useEffect(() => {
    setLookupFailure(null);
    if (!unlistedThreadId) return;
    const controller = new AbortController();
    alcuinApi.getThreadTitle(unlistedThreadId, controller.signal).then(thread => {
      if (controller.signal.aborted) return;
      setData(current => current && thread.workspace_id === current.workspace.id && !current.threads.some(item => item.id === thread.id)
        ? { ...current, threads: [thread, ...current.threads] } : current);
    }).catch(error => {
      if (!controller.signal.aborted) setLookupFailure({ id: unlistedThreadId, missing: error instanceof AlcuinApiError && (error.status === 403 || error.status === 404) });
    });
    return () => controller.abort();
  }, [unlistedThreadId, lookupAttempt]);

  const refreshThreadTitle = useThreadTitle({
    workspaceId: data?.workspace.id,
    threadId: surface === "studio" ? activeThreadId : null,
    needsTitle: Boolean(activeThread && threadTitleStatus(activeThread) !== "ready"),
    onUpdated: acceptThreadTitle,
  });

  const refresh = useCallback(async () => {
    try {
      const bootstrap = await alcuinApi.bootstrap();
      setData((current) => current?.workspace.id === bootstrap.workspace.id ? {
        ...bootstrap,
        threads: bootstrap.threads.map((thread) => {
          const previous = current.threads.find((item) => item.id === thread.id);
          return previous ? mergeThreadTitle(thread, previous) : thread;
        }),
      } : bootstrap);
      setSelectedAgentId((current) => {
        const saved = window.localStorage.getItem("alcuin-agent-id");
        const candidate = current ?? saved;
        const next = bootstrap.agents.some((agent) => agent.id === candidate)
          ? candidate
          : bootstrap.agents[0]?.id ?? null;
        if (next) window.localStorage.setItem("alcuin-agent-id", next);
        else window.localStorage.removeItem("alcuin-agent-id");
        return next;
      });
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to connect to Alcuin API");
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshCustomization = useCallback(async () => {
    try {
      const [nextSkills, nextRules] = await Promise.all([
        alcuinApi.listSkills(),
        alcuinApi.listRules(),
      ]);
      setSkills(nextSkills);
      setRules(nextRules);
      setCustomizationError(null);
    } catch (reason) {
      setCustomizationError(reason instanceof Error ? reason.message : "Unable to load Agent capabilities");
    }
  }, []);

  const refreshProviders = useCallback(async () => {
    try {
      setProviders(await alcuinApi.listProviders());
      setProviderCatalogError(null);
    } catch (reason) {
      setProviderCatalogError(reason instanceof Error ? reason.message : "Unable to load model profiles");
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void refreshCustomization(); }, [refreshCustomization]);
  useEffect(() => { void refreshProviders(); }, [refreshProviders]);
  useEffect(() => {
    if (!data || surface !== "studio" || requestedThread === undefined) return;
    const requested = requestedThread;
    if (studioLocation && studioLocation.threadId === requested && !data.threads.some(item => item.id === requested)) {
      setActiveThreadId(null);
      return;
    }
    if (requested === "new") {
      setActiveThreadId(null);
      return;
    }
    if (requested) {
      const thread = data.threads.find((item) => item.id === requested);
      if (thread) {
        setActiveThreadId(thread.id);
        setSelectedAgentId(thread.agent_id);
        window.localStorage.setItem("alcuin-agent-id", thread.agent_id);
        window.localStorage.setItem(`alcuin-thread-id:${thread.agent_id}`, thread.id);
        return;
      }
    }

    const agentId = selectedAgentId ?? data.agents[0]?.id;
    if (!agentId) {
      setActiveThreadId(null);
      return;
    }
    const saved = window.localStorage.getItem(`alcuin-thread-id:${agentId}`);
    const thread = data.threads.find((item) => item.id === saved && item.agent_id === agentId)
      ?? data.threads.find((item) => item.agent_id === agentId);
    setActiveThreadId(thread?.id ?? null);
    if (thread && !requested) router.replace(`/studio?thread=${encodeURIComponent(thread.id)}`, { scroll: false });
  }, [data, studioLocation, requestedThread, router, selectedAgentId, surface]);
  useEffect(() => {
    setCommandKey(/Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘" : "Ctrl");
    const saved = window.localStorage.getItem("alcuin-theme");
    const nextTheme = saved === "dark" ? "dark" : "light";
    setTheme(nextTheme);
    document.documentElement.dataset.theme = nextTheme;
  }, []);
  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 820px)");
    const closeOnMobile = () => {
      if (mobile.matches) setSidebarOpen(false);
    };
    closeOnMobile();
    mobile.addEventListener("change", closeOnMobile);
    return () => mobile.removeEventListener("change", closeOnMobile);
  }, []);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        const otherDialog = !commandOpen && document.querySelector(
          'dialog[open], [role="dialog"]:not([aria-hidden="true"]):not([inert]), .sheet-backdrop',
        );
        if (event.repeat || otherDialog) return;
        setCommandOpen(!commandOpen);
      }
      if (event.key === "Escape") {
        setCommandOpen(false);
        setCreateAgentOpen(false);
        setSettingsOpen(false);
        if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [commandOpen]);

  const openSettings = useCallback(async () => {
    setSettingsOpen(true);
    setPreferenceState("loading");
    setPreferenceError(null);
    try {
      const next = await alcuinApi.getPreferences();
      setPreferences(next);
      setPreferenceDraft(next.content);
      setPreferenceState("saved");
    } catch (reason) {
      setPreferenceState("error");
      setPreferenceError(reason instanceof Error ? reason.message : t("Unable to load preferences"));
    }
  }, [t]);

  const savePreferences = useCallback(async () => {
    if (!preferences || preferenceState === "saving") return;
    setPreferenceState("saving");
    setPreferenceError(null);
    try {
      const next = await alcuinApi.updatePreferences(preferences.revision, preferenceDraft);
      setPreferences(next);
      setPreferenceDraft(next.content);
      setPreferenceState("saved");
    } catch (reason) {
      setPreferenceState("error");
      setPreferenceError(reason instanceof Error ? reason.message : t("Unable to save preferences"));
    }
  }, [preferenceDraft, preferenceState, preferences, t]);

  const activeAgent = data?.agents.find((agent) => agent.id === selectedAgentId) ?? data?.agents[0];
  const switchTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem("alcuin-theme", next);
  };
  const navigate = (target: Surface) => {
    setCommandOpen(false);
    router.push(`/${target}`);
  };
  const selectAgent = useCallback((agentId: string) => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    setSelectedAgentId(agentId);
    window.localStorage.setItem("alcuin-agent-id", agentId);
    router.push("/agents");
  }, [router]);
  const selectThread = useCallback((thread: Thread) => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    setSelectedAgentId(thread.agent_id);
    setActiveThreadId(thread.id);
    window.localStorage.setItem("alcuin-agent-id", thread.agent_id);
    window.localStorage.setItem(`alcuin-thread-id:${thread.agent_id}`, thread.id);
    setRequestedThread(thread.id);
    router.push(`/studio?thread=${encodeURIComponent(thread.id)}`);
  }, [router]);
  const startNewThread = useCallback(() => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    if (activeAgent) window.localStorage.removeItem(`alcuin-thread-id:${activeAgent.id}`);
    setActiveThreadId(null);
    setRequestedThread("new");
    router.push("/studio?thread=new");
  }, [activeAgent, router]);
  const acceptCreatedThread = useCallback((thread: Thread) => {
    setActiveThreadId(thread.id);
    setData((current) => current ? {
      ...current,
      threads: [thread, ...current.threads.filter((item) => item.id !== thread.id)],
    } : current);
    window.localStorage.setItem(`alcuin-thread-id:${thread.agent_id}`, thread.id);
    setRequestedThread(thread.id);
    router.replace(`/studio?thread=${encodeURIComponent(thread.id)}`, { scroll: false });
  }, [router]);
  const openCreateAgent = useCallback(() => {
    setAgentForm({ name: "", slug: "", description: "", instructions: t(DEFAULT_AGENT_INSTRUCTIONS) });
    setSlugTouched(false);
    setCreateAgentError(null);
    setCreateAgentOpen(true);
  }, [t]);
  const createAgentValid = agentForm.name.trim().length >= 2
    && /^[a-z][a-z0-9-]{2,63}$/.test(agentForm.slug)
    && agentForm.instructions.trim().length >= 8;
  const createAgent = async () => {
    if (!createAgentValid) return;
    setCreatingAgent(true);
    setCreateAgentError(null);
    try {
      const created = await alcuinApi.createAgent(
        agentForm.slug,
        newAgentDefinition(
          agentForm.name.trim(),
          agentForm.description.trim(),
          agentForm.instructions.trim(),
        ),
      );
      setSelectedAgentId(created.id);
      window.localStorage.setItem("alcuin-agent-id", created.id);
      setCreateAgentOpen(false);
      await refresh();
      router.push("/agents");
    } catch (reason) {
      setCreateAgentError(reason instanceof Error ? reason.message : t("Unable to create agent"));
    } finally {
      setCreatingAgent(false);
    }
  };
  const view = useMemo(() => {
    if (!data) return null;
    if (unlistedThreadId) {
      const failure = lookupFailure?.id === unlistedThreadId ? lookupFailure : null;
      return <div className="panel-empty"><p role="status">{failure?.missing
        ? (locale === "zh" ? "无法在当前工作区打开这段对话。" : "This conversation is unavailable in this workspace.")
        : failure ? (locale === "zh" ? "暂时无法打开这段对话。" : "We couldn’t load this conversation.")
        : (locale === "zh" ? "正在打开对话…" : "Opening conversation…")}</p>
        {failure && (failure.missing ? <Link className="button secondary" href="/studio">{t("Studio")}</Link>
          : <button className="button secondary" onClick={() => setLookupAttempt(n => n + 1)}>{t("Try again")}</button>)}</div>;
    }
    switch (surface) {
      case "agents": return (
        <AgentBuilderView
          key={activeAgent?.current_version_id}
          agent={activeAgent}
          agents={data.agents}
          knowledgeSources={data.knowledge_sources}
          tools={data.tools}
          skills={skills}
          rules={rules}
          customizationError={customizationError}
          onChanged={refresh}
          onCreateAgent={openCreateAgent}
          onSelectAgent={selectAgent}
        />
      );
      case "extensions": return <ExtensionsView extensions={data.extensions} skills={skills} rules={rules} customizationError={customizationError} onChanged={async () => { await Promise.all([refresh(), refreshCustomization()]); }} />;
      case "runs": return <RunsView runs={data.runs} />;
      case "embed": return <EmbedView agent={activeAgent} />;
      default: return (
        <StudioView
          onMessageDraftChange={setMessageDraftKey}
          workspace={data.workspace}
          agent={activeAgent}
          extensions={data.extensions}
          skills={skills}
          rules={rules}
          providers={providers}
          providerCatalogError={providerCatalogError}
          customizationError={customizationError}
          destination={studioLocation?.threadId === activeThreadId ? studioLocation : null}
          activeThreadId={activeThreadId}
          activeThreadTitle={activeThread ? threadTitleText(activeThread, locale) : undefined}
          onThreadActivity={refreshThreadTitle}
          onThreadCreated={acceptCreatedThread}
          onRunCreated={refresh}
        />
      );
    }
  }, [acceptCreatedThread, activeAgent, activeThread, activeThreadId, customizationError, data, locale, openCreateAgent, providerCatalogError, providers, studioLocation, unlistedThreadId, lookupFailure, setLookupAttempt, t, refresh, refreshCustomization, refreshThreadTitle, rules, selectAgent, skills, surface]);

  return (
    <main className="app-frame">
      {surface === "studio" && <Suspense fallback={null}><StudioRouteReader onRoute={readStudioRoute} /></Suspense>}
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button quiet" onClick={() => setSidebarOpen((open) => !open)} aria-label={t("Toggle sidebar")} aria-expanded={sidebarOpen} aria-controls="workbench-sidebar">
            {sidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </button>
          <Link className="brand" href="/studio"><AlcuinMark size={28} /><span>Alcuin</span></Link>
          <span className="topbar-separator" />
          <span className="workspace-name">{data?.workspace.name ?? t("Workspace")}</span>
        </div>
        <div className="topbar-actions">
          <button className="command-trigger" aria-label={t("Search or jump to")} aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" aria-expanded={commandOpen} onClick={event => { event.currentTarget.focus(); setCommandOpen(true); }}><Search size={14} /><span>{t("Search or jump to")}</span><kbd>{commandKey} K</kbd></button>
          <button className="language-switch" onClick={toggleLocale} aria-label={t(locale === "en" ? "Switch to Chinese" : "Switch to English")} title={t(locale === "en" ? "Switch to Chinese" : "Switch to English")}><Languages size={14} /><span>{locale === "en" ? "中文" : "EN"}</span></button>
          <button className="icon-button quiet" onClick={switchTheme} aria-label={t("Toggle theme")}>{theme === "light" ? <Moon size={16} /> : <Sun size={16} />}</button>
          <button className="icon-button quiet settings-button" aria-label={t("Settings")} onClick={() => void openSettings()}><Settings2 size={16} /></button>
        </div>
      </header>

      <div className="workspace-frame">
        {sidebarOpen && <button type="button" className="sidebar-backdrop" aria-label={t("Toggle sidebar")} onClick={() => setSidebarOpen(false)} />}
        <aside id="workbench-sidebar" className={clsx("sidebar", !sidebarOpen && "sidebar-collapsed")}>
          <nav className="primary-nav" aria-label={t("Primary")}>
            {nav.map((item) => (
              <Link key={item.id} href={`/${item.id}`} className={clsx("nav-item", pathname === `/${item.id}` && "active")} aria-current={pathname === `/${item.id}` ? "page" : undefined} title={t(item.label)} onClick={() => { if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false); }}>
                <item.icon size={16} /><span>{t(item.label)}</span>
              </Link>
            ))}
          </nav>
          <div className="sidebar-section">
            <div className="sidebar-heading"><span>{t("Agents")}</span><button aria-label={t("New agent")} onClick={openCreateAgent}><Plus size={14} /></button></div>
            {data?.agents.map((agent) => (
              <Link href="/agents" className={clsx("resource-row", agent.id === activeAgent?.id && "active-resource")} key={agent.id} onClick={() => selectAgent(agent.id)}>
                <span className="agent-glyph"><Command size={13} /></span>
                <span><strong>{agent.name}</strong><small>{statusLabel(agent.status, locale)}</small></span>
              </Link>
            ))}
          </div>
          <div className="sidebar-section threads-section">
            <div className="sidebar-heading"><span>{t("Recent threads")}</span></div>
            <button
              type="button"
              className={clsx("thread-row", "new-thread-row", surface === "studio" && activeThreadId === null && "active")}
              aria-current={surface === "studio" && activeThreadId === null ? "page" : undefined}
              onClick={startNewThread}
            >
              <Plus size={12} /><span>{t("New thread")}</span>
            </button>
            {data?.threads.slice(0, 6).map((thread) => (
              <button
                type="button"
                className={clsx("thread-row", surface === "studio" && thread.id === activeThreadId && "active")}
                key={thread.id}
                aria-current={surface === "studio" && thread.id === activeThreadId ? "page" : undefined}
                onClick={() => selectThread(thread)}
              >
                <ThreadTitle thread={thread} />
              </button>
            ))}
          </div>
          <div className="sidebar-footer" role="status" data-state={loading ? "loading" : error ? "error" : "connected"}><span className="runtime-dot" />{loading ? (locale === "zh" ? "连接工作区…" : "Connecting workspace…") : error ? (locale === "zh" ? "工作区连接失败" : "Workspace unavailable") : t("API connected")}</div>
        </aside>

        <section className="surface">
          {loading && <div className="loading-state"><AlcuinMark className="pulse" size={44} /><p>{t("Composing workspace…")}</p></div>}
          {!loading && error && <div className="connection-error"><span className="mini-mark">!</span><h2>{t("Alcuin API is offline")}</h2><p>{error === "Unable to connect to Alcuin API" ? t("Unable to connect to Alcuin API") : error}</p><code>pnpm dev:api</code><button onClick={() => void refresh()}>{t("Try again")}</button></div>}
          {!loading && !error && view}
        </section>
      </div>

      {createAgentOpen && (
        <div className="sheet-backdrop" onMouseDown={() => !creatingAgent && setCreateAgentOpen(false)}>
          <aside className="inspect-sheet agent-create-sheet" role="dialog" aria-modal="true" aria-labelledby="create-agent-title" onMouseDown={(event) => event.stopPropagation()}>
            <header><div><AlcuinMark size={32} /><div><small>{t("Agent definition")}</small><h2 id="create-agent-title">{t("Create agent")}</h2></div></div><button className="icon-button quiet" aria-label={t("Close create agent")} onClick={() => setCreateAgentOpen(false)} disabled={creatingAgent}><X size={16} /></button></header>
            <div className="wizard-body agent-create-body">
              <p className="agent-create-intro">{t("Start with a small, domain-neutral definition. Bind tools and knowledge explicitly in the Builder.")}</p>
              <label className="field"><span>{t("Agent name")}</span><input autoFocus value={agentForm.name} onChange={(event) => { const name = event.target.value; setAgentForm((current) => ({ ...current, name, slug: slugTouched ? current.slug : slugFromName(name) })); }} placeholder={t("Research Copilot")} /></label>
              <label className="field"><span>{t("Agent slug")}</span><input value={agentForm.slug} onChange={(event) => { setSlugTouched(true); setAgentForm({ ...agentForm, slug: event.target.value.toLowerCase() }); }} placeholder="research-copilot" /><small>{t("Lowercase letters, numbers, and hyphens. This identifier is stable after creation.")}</small></label>
              <label className="field"><span>{t("Description")}</span><textarea rows={3} value={agentForm.description} onChange={(event) => setAgentForm({ ...agentForm, description: event.target.value })} placeholder={t("What this agent is responsible for.")} /></label>
              <label className="field"><span>{t("System instructions")}</span><textarea rows={7} value={agentForm.instructions} onChange={(event) => setAgentForm({ ...agentForm, instructions: event.target.value })} /></label>
              {createAgentError && <div className="wizard-error">{createAgentError}</div>}
            </div>
            <footer><button className="button secondary" onClick={() => setCreateAgentOpen(false)} disabled={creatingAgent}>{t("Cancel")}</button><button className="button dark" onClick={() => void createAgent()} disabled={creatingAgent || !createAgentValid}>{creatingAgent ? <span className="micro-loader" /> : <Plus size={14} />}{t(creatingAgent ? "Creating agent…" : "Create draft")}</button></footer>
          </aside>
        </div>
      )}

      {commandOpen && <WorkspaceSearch key={messageDraftKey ?? "navigation"} draftKey={surface === "studio" ? messageDraftKey : null} pages={nav} threads={data?.threads ?? []}
        onClose={() => setCommandOpen(false)} onPage={navigate} onThread={selectThread}
        onMessage={(hit, query) => {
          rememberMessageMatch(hit, query);
          if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
          const params = new URLSearchParams({ thread: hit.thread_id, run: hit.run_id, speaker: hit.role });
          const href = `/studio?${params}`;
          const current = new URL(window.location.href);
          if (current.pathname === "/studio" && !current.searchParams.has("question") && !current.searchParams.has("approval") &&
              [...params].every(([key, value]) => current.searchParams.get(key) === value)) {
            window.dispatchEvent(new Event("alcuin:reveal-message"));
          } else {
            router.push(href, { scroll: false });
          }
        }}
      />}

      {settingsOpen && (
        <div className="sheet-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <aside className="inspect-sheet preferences-sheet" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div><span className="extension-logo"><Settings2 size={18} /></span><div><small>{t("Workspace")}</small><h2>{t("Workspace preferences")}</h2></div></div>
              <button className="icon-button quiet" aria-label={t("Close")} onClick={() => setSettingsOpen(false)}><X size={16} /></button>
            </header>
            <div className="preferences-body">
              <div className="context-ledger-note"><strong>{t("Applied to every local Studio conversation")}</strong><p>{t("Write stable language, tone, formatting, and collaboration preferences. Do not put credentials or task-specific instructions here.")}</p></div>
              {preferenceState === "loading" ? <div className="panel-loading"><span className="micro-loader" />{t("Loading preferences…")}</div> : <label className="field"><span>{t("Preference instructions")}</span><textarea className="instruction-editor" rows={14} value={preferenceDraft} onChange={(event) => { setPreferenceDraft(event.target.value); setPreferenceState("unsaved"); }} placeholder={t("For example: answer in concise Chinese, keep code terms in English…")} /><small>{t("{count} / 20,000 characters", { count: preferenceDraft.length.toLocaleString() })}</small></label>}
              {preferenceError && <div className="wizard-error">{preferenceError}</div>}
            </div>
            <footer><span className={`save-indicator ${preferenceState}`}>{t(preferenceState === "saved" ? "Saved" : preferenceState === "unsaved" ? "Unsaved changes" : preferenceState === "saving" ? "Saving…" : preferenceState === "error" ? "Save failed" : "Loading…")}</span><button className="button dark" disabled={!preferences || preferenceState === "loading" || preferenceState === "saved" || preferenceState === "saving"} onClick={() => void savePreferences()}>{t("Save preferences")}</button></footer>
          </aside>
        </div>
      )}
    </main>
  );
}
