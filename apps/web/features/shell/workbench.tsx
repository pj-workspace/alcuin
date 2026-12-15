"use client";

import type {
  Agent,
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
  ChevronDown,
  PanelsTopLeft,
  SquarePen,
  GalleryVerticalEnd,
  Languages,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings2,
  Sun,
  Workflow,
  WifiOff,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { clsx } from "clsx";

import { AgentsView } from "@/features/agents";
import { NewAssistantDialog } from "@/features/agents/new-assistant-dialog";
import { AlcuinMark } from "@/shared/components/alcuin-mark";
import { EmbedView } from "@/features/embed";
import { ExtensionsView } from "@/features/extensions";
import { RunsView } from "@/features/runs";
import { StudioRouteReader, type StudioLocation } from "@/features/studio/studio-location";
import { StudioView } from "@/features/studio";
import { alcuinApi } from "@/shared/lib/api";
import { useI18n, type MessageKey } from "@/shared/lib/i18n";
import { useChatSearch } from "./use-chat-search";
import styles from "./conversation-sidebar.module.css";
import { usePendingRequests } from "./use-pending-requests";
import { PendingRequestsSidebar } from "./pending-requests-sidebar";
import { TaskActivity } from "./task-activity";
import { requestHref } from "./request-trip";
import { RequestTripBar, useRequestTrip } from "./request-trip-bar";
import { WorkspaceSearch } from "./workspace-search";
import { ConversationHistoryRow } from "./conversation-history-row";
import { DraftThreadButton } from "./draft-thread-button";
import { composerDraftKey } from "@/features/studio/composer-draft-store";
import { groupChatHistory, mergeThreadTitle, threadTitleStatus, threadTitleText } from "./thread-title-model";
import { useThreadTitle } from "./use-thread-title";
import { usePlanLabel } from "@/features/studio/tasks/use-plan-recovery";

export type Surface = "studio" | "agents" | "extensions" | "runs" | "embed";

const workspacePages = [
  { id: "agents", label: "Assistants", icon: Bot },
  { id: "extensions", label: "Extensions", icon: Blocks },
  { id: "runs", label: "Runs", icon: Workflow },
] satisfies Array<{ id: Surface; label: MessageKey; icon: typeof Bot }>;

const nav = [{ id: "studio", label: "Studio", icon: GalleryVerticalEnd } as const, ...workspacePages];

export function Workbench({ surface }: { surface: Surface }) {
  const { locale, t, toggleLocale } = useI18n();
  const pathname = usePathname();
  const router = useRouter();
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const { index: pendingRequests, refresh: refreshPendingRequests } = usePendingRequests(data?.workspace.id);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sidebarPreference, setSidebarOpen] = useState<boolean | null>(null);
  const sidebarOpen = sidebarPreference ?? true;
  const [titleEditMode, setTitleEditMode] = useState(false);
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const endTitleEditing = useCallback(() => {
    setEditingThreadId(null);
    setTitleEditMode(false);
  }, []);
  useEffect(() => {
    if (!sidebarOpen) endTitleEditing();
  }, [sidebarOpen, endTitleEditing]);
  const [workspacePagesOpen, setWorkspacePagesOpen] = useState(surface !== "studio");
  const historyLabel = locale === "zh" ? "历史对话" : "Chat history";
  const workspaceToolsLabel = locale === "zh" ? "工作区工具" : "Workspace tools";
  const [messageDraftKey, setMessageDraftKey] = useState<string | null>(null);
  const [commandKey, setCommandKey] = useState("Ctrl");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [requestedThread, setRequestedThread] = useState<string | null>();
  const [studioLocation, setStudioLocation] = useState<StudioLocation | null>(null);
  const [studioHref, setStudioHref] = useState<string | null>(null);
  const { panel: searchPanel, open: openSearch, close: closeSearch, follow: followSearch, backToResults, position: searchPosition, restored: searchRestored } =
    useChatSearch(data?.workspace.id, activeThreadId, surface === "studio" ? studioHref : null, surface === "studio" ? messageDraftKey : null);
  const commandOpen = Boolean(searchPanel);
  const [requestedAgentId, setRequestedAgentId] = useState<string | null>(null);
  const readStudioRoute = useCallback((thread: string | null, location: StudioLocation | null, agentId?: string | null) => {
    setStudioHref(window.location.pathname + window.location.search);
    setRequestedAgentId(agentId ?? null);
    setRequestedThread(thread);
    setStudioLocation(location);
  }, []);
  const [createAgentOpen, setCreateAgentOpen] = useState(false);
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
  const acceptThreadTitle = useCallback((thread: Thread, fromWatcher = false) => {
    setData((current) => {
      if (!current || current.workspace.id !== thread.workspace_id) return current;
      let changed = false;
      const threads = current.threads.map((item) => {
        if (fromWatcher && threadTitleStatus(item) === "ready") return item;
        const updated = mergeThreadTitle(item, thread);
        if (updated !== item) changed = true;
        return updated;
      });
      return changed ? { ...current, threads } : current;
    });
  }, []);
  const activeThread = data?.threads.find((thread) => thread.id === activeThreadId);
  const activePlanLabel = usePlanLabel(activeThread);
  const [lastRead, setLastRead] = useState<{ workspace: string; thread: string | null } | null>(null);
  const workspaceId = data?.workspace.id;
  const openThreadId = surface === "studio" && activeThread?.id === requestedThread ? activeThread?.id : undefined;
  useEffect(() => {
    if (!workspaceId) return;
    const key = `alcuin:last-open-chat:${workspaceId}`;
    let thread = openThreadId ?? null;
    try {
      if (thread) localStorage.setItem(key, thread);
      else thread = localStorage.getItem(key);
    } catch { /* Remember the open chat in this tab when storage is unavailable. */ }
    setLastRead(previous => {
      if (!thread && previous?.workspace === workspaceId) return previous;
      return previous?.workspace === workspaceId && previous.thread === thread ? previous : { workspace: workspaceId, thread };
    });
  }, [workspaceId, openThreadId]);
  const resumeThread = !requestedAgentId && lastRead?.workspace === workspaceId
    ? data?.threads.find(thread => thread.id === lastRead?.thread && thread.workspace_id === workspaceId) : undefined;
  const unlistedThreadId = surface === "studio" && data && requestedThread && requestedThread !== "new"
    && !data.threads.some(thread => thread.id === requestedThread) ? requestedThread : null;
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

  const acceptGeneratedTitle = useCallback((thread: Thread) => {
    acceptThreadTitle(thread, true);
  }, [acceptThreadTitle]);
  const refreshThreadTitle = useThreadTitle({
    workspaceId: data?.workspace.id,
    threadId: surface === "studio" ? activeThreadId : null,
    needsTitle: Boolean(activeThread && threadTitleStatus(activeThread) !== "ready"),
    onUpdated: acceptGeneratedTitle,
  });

  const refresh = useCallback(async () => {
    try {
      setLoading(true);
      const bootstrap = await alcuinApi.bootstrap();
      if ((surface === "studio" || surface === "agents") && !("default_chat_preview" in bootstrap) && !bootstrap.agents.some(agent => agent.is_chat_default)) {
        const assistant = await alcuinApi.ensureChatAgent();
        bootstrap.agents = [...bootstrap.agents.filter(agent => agent.id !== assistant.id), { ...assistant, is_chat_default: true }];
      }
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
          : (bootstrap.agents.find(agent => agent.is_chat_default) ?? bootstrap.agents[0])?.id ?? null;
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
  }, [surface]);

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
    if (unlistedThreadId) {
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
        return;
      }
    }

    setActiveThreadId(null);
    if (!requested) router.replace("/studio?thread=new", { scroll: false });
  }, [data, unlistedThreadId, requestedThread, router, surface]);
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
      endTitleEditing();
      if (mobile.matches) setSidebarOpen(false);
      else setSidebarOpen(previous => previous ?? true);
    };
    closeOnMobile();
    mobile.addEventListener("change", closeOnMobile);
    return () => mobile.removeEventListener("change", closeOnMobile);
  }, [endTitleEditing]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        const otherDialog = !commandOpen && document.querySelector(
          'dialog[open], [role="dialog"]:not([aria-hidden="true"]):not([inert]), .sheet-backdrop',
        );
        if (event.repeat || otherDialog) return;
        if (commandOpen) closeSearch(); else openSearch();
      }
      if (event.key === "Escape") {
        if (document.querySelector("dialog[open]")) return;
        closeSearch();
        setSettingsOpen(false);
        if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [commandOpen, closeSearch, openSearch]);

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

  const defaultChatAgent = data?.agents.find(agent => agent.is_chat_default) ?? data?.default_chat_preview ?? undefined;
  const draftAgent = data?.agents.find(agent => agent.id === requestedAgentId) ?? defaultChatAgent;
  const activeAgent = data?.agents.find(agent => agent.id === activeThread?.agent_id) ?? draftAgent;
  const trip = useRequestTrip(surface === "studio" ? studioHref : null, workspaceId, activeThreadId,
    activeAgent?.id, Boolean(requestedAgentId && requestedAgentId === activeAgent?.id));
  const resumeDraft = trip.resume;
  const [currentTaskStatus, setCurrentTaskStatus] = useState<string>();
  const followRequest = trip.follow;
  const showCurrentTask = useCallback((id: string) => {
    if (!activeThreadId) return;
    const target = { thread_id: activeThreadId, task_id: id };
    followRequest(target);
    router.replace(requestHref(target), { scroll: false });
  }, [activeThreadId, followRequest, router]);
  const selectedAgent = data?.agents.find(agent => agent.id === selectedAgentId) ?? data?.agents[0];
  const switchTheme = () => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    window.localStorage.setItem("alcuin-theme", next);
  };
  const navigate = (target: Surface) => {
    closeSearch();
    router.push(`/${target}`);
  };
  const selectAgent = useCallback((agentId: string) => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    setSelectedAgentId(agentId);
    window.localStorage.setItem("alcuin-agent-id", agentId);
    router.push(`/agents?edit=${encodeURIComponent(agentId)}`);
  }, [router]);
  const selectThread = useCallback((thread: Thread) => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    setSelectedAgentId(thread.agent_id);
    setActiveThreadId(thread.id);
    window.localStorage.setItem("alcuin-agent-id", thread.agent_id);
    setRequestedThread(thread.id);
    router.push(`/studio?thread=${encodeURIComponent(thread.id)}`);
  }, [router]);
  const openBranch = useCallback((thread: Thread) => {
    setData(current => current ? {
      ...current, threads: [thread, ...current.threads.filter(item => item.id !== thread.id)],
    } : current);
    selectThread(thread);
  }, [selectThread]);
  const startNewThread = useCallback(() => {
    if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
    setRequestedAgentId(null);
    setActiveThreadId(null);
    setRequestedThread("new");
    router.push("/studio?thread=new");
  }, [router]);
  const acceptCreatedThread = useCallback((thread: Thread) => {
    setActiveThreadId(thread.id);
    setData((current) => current ? {
      ...current,
      threads: [thread, ...current.threads.filter((item) => item.id !== thread.id)],
    } : current);
    setRequestedThread(thread.id);
    router.replace(`/studio?thread=${encodeURIComponent(thread.id)}`, { scroll: false });
  }, [router]);
  const openCreateAgent = useCallback(() => setCreateAgentOpen(true), []);
  const chatWithAgent = useCallback((agentId: string) => {
    window.localStorage.setItem("alcuin-agent-id", agentId);
    setSelectedAgentId(agentId);
    setActiveThreadId(null);
    setRequestedThread("new");
    setRequestedAgentId(agentId);
    router.push(`/studio?thread=new&agent=${encodeURIComponent(agentId)}`);
  }, [router]);
  const enterCreatedAssistant = (agent: Agent) => {
    setData(current => current?.workspace.id === agent.workspace_id
      ? { ...current, agents: [...current.agents.filter(item => item.id !== agent.id), agent] } : current);
    setCreateAgentOpen(false);
    chatWithAgent(agent.id);
  };
  const view = useMemo(() => {
    if (!data) return null;
    if (surface === "studio" && requestedThread === "new" && requestedAgentId && !data.agents.some(agent => agent.id === requestedAgentId)) {
      return <div className="panel-empty">
        <p role="status">{locale === "zh" ? "当前工作区没有这个助手。" : "This assistant is unavailable in this workspace."}</p>
        <Link className="button secondary" href="/studio?thread=new">{t("Start new chat")}</Link>
      </div>;
    }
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
        <Suspense fallback={null}><AgentsView
          agents={data.agents}
          defaultPreview={data.default_chat_preview}
          providers={providers}
          providerCatalogError={providerCatalogError}
          knowledgeSources={data.knowledge_sources}
          tools={data.tools}
          skills={skills}
          rules={rules}
          customizationError={customizationError}
          onChanged={refresh}
          onCreateAgent={openCreateAgent}
          onSelectAgent={selectAgent}
          onStartChat={chatWithAgent}
        /></Suspense>
      );
      case "extensions": return <ExtensionsView extensions={data.extensions} skills={skills} rules={rules} customizationError={customizationError} onChanged={async () => { await Promise.all([refresh(), refreshCustomization()]); }} />;
      case "runs": return <Suspense fallback={null}><RunsView runs={data.runs} /></Suspense>;
      case "embed": return <EmbedView agent={selectedAgent} />;
      default: return (
        <StudioView
          webSearchAvailable={data.tools.some(tool => tool.id === "web.search" && tool.available)}
          onFindInChat={openSearch}
          onBackToResults={backToResults}
          searchPosition={searchPosition}
          onSearchPositionRestored={searchRestored}
          onMessageDraftChange={setMessageDraftKey}
          resumeDraft={resumeDraft}
          workspace={data.workspace}
          agent={activeAgent}
          explicitAssistant={Boolean(requestedAgentId && requestedAgentId === activeAgent?.id)}
          extensions={data.extensions}
          skills={skills}
          rules={rules}
          providers={providers}
          providerCatalogError={providerCatalogError}
          onReloadModels={refreshProviders}
          customizationError={customizationError}
          destination={studioLocation?.threadId === activeThreadId ? studioLocation : null}
          activeThreadId={activeThreadId}
          activeThreadTitle={activeThread ? threadTitleText(activeThread, locale, activePlanLabel) : undefined}
          resumeChat={resumeThread ? { id: resumeThread.id, title: threadTitleText(resumeThread, locale) } : undefined}
          onThreadActivity={refreshThreadTitle}
          onTaskStatusChange={setCurrentTaskStatus}
          onShowCurrentTask={showCurrentTask}
          onThreadCreated={acceptCreatedThread}
          onBranchCreated={openBranch}
          onPendingRequestsChange={refreshPendingRequests}
          onRunCreated={refresh}
        />
      );
    }
  }, [activePlanLabel, resumeDraft, showCurrentTask, resumeThread, openBranch, openSearch, backToResults, searchPosition, searchRestored, acceptCreatedThread, activeAgent, selectedAgent, activeThread, activeThreadId, chatWithAgent, customizationError, data, locale, openCreateAgent, providerCatalogError, providers, studioLocation, unlistedThreadId, requestedAgentId, requestedThread, lookupFailure, setLookupAttempt, t, refresh, refreshCustomization, refreshThreadTitle, refreshPendingRequests, refreshProviders, rules, selectAgent, skills, surface]);

  const historyGroups = groupChatHistory(data?.threads ?? []);
  const periodLabels = locale === "zh" ? { today: "今天", week: "过去七天", earlier: "更早" } :
    { today: "Today", week: "Previous 7 days", earlier: "Earlier" };
  const studioShell = surface === "studio";
  const toggleSidebar = (
    <button className="icon-button quiet" onClick={() => setSidebarOpen(!sidebarOpen)}
      aria-label={t("Toggle sidebar")} aria-expanded={sidebarOpen} aria-controls="workbench-sidebar">
      {sidebarOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
    </button>
  );
  const brand = <Link className="brand" href="/studio"><AlcuinMark size={28} /><span>Alcuin</span></Link>;
  const searchWorkspace = (
    <button className="command-trigger" aria-label={t("Search or jump to")} aria-haspopup="dialog"
      aria-keyshortcuts="Control+K Meta+K" aria-expanded={commandOpen}
      onClick={event => { event.currentTarget.focus(); openSearch(); }}>
      <Search size={14} /><span>{t("Search or jump to")}</span><kbd>{commandKey} K</kbd>
    </button>
  );
  const languageLabel = t(locale === "en" ? "Switch to Chinese" : "Switch to English");
  const switchLanguage = (
    <button className="language-switch" onClick={toggleLocale} aria-label={languageLabel} title={languageLabel}>
      <Languages size={14} /><span>{locale === "en" ? "中文" : "EN"}</span>
    </button>
  );
  const themeButton = (
    <button className="icon-button quiet" onClick={switchTheme} aria-label={t("Toggle theme")} title={t("Toggle theme")}>
      {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
    </button>
  );
  const settingsButton = (
    <button className="icon-button quiet settings-button" aria-label={t("Settings")} title={t("Settings")} onClick={() => void openSettings()}>
      <Settings2 size={16} />{studioShell && <span>{t("Settings")}</span>}
    </button>
  );

  return (
    <main className={clsx("app-frame", studioShell && styles.studioFrame)}>
      {studioShell && <Suspense fallback={null}><StudioRouteReader onRoute={readStudioRoute} /></Suspense>}
      {studioShell ? (
        <header className={clsx("topbar", styles.phoneBar)}>
          {toggleSidebar}
          {searchWorkspace}
        </header>
      ) : (
        <header className="topbar">
          <div className="topbar-left">
            {toggleSidebar}{brand}<span className="topbar-separator" />
            <span className="workspace-name">{data?.workspace.name ?? t("Workspace")}</span>
          </div>
          <div className="topbar-actions">{searchWorkspace}{switchLanguage}{themeButton}{settingsButton}</div>
        </header>
      )}

      <div className="workspace-frame" data-initial-sidebar={sidebarPreference === null || undefined}>
        {sidebarOpen && <button type="button" className="sidebar-backdrop" aria-label={t("Toggle sidebar")} onClick={() => setSidebarOpen(false)} />}
        <aside id="workbench-sidebar" className={clsx("sidebar", !sidebarOpen && "sidebar-collapsed")}>
          {studioShell && <header className={clsx("topbar", styles.sidebarBrand)}>{brand}{toggleSidebar}</header>}
          <nav className="primary-nav" aria-label={t("Primary")}>
            <DraftThreadButton
              type="button"
              aria-label={t("Start new chat")}
              title={t("Start new chat")}
              className={clsx("thread-row", "new-thread-row", styles.newChat, surface === "studio" && activeThreadId === null && "active")}
              aria-current={surface === "studio" && activeThreadId === null ? "page" : undefined}
              draftScope={data && defaultChatAgent ? composerDraftKey(data.workspace.id, defaultChatAgent.id, null) : undefined}
              onClick={startNewThread}
            >
              <SquarePen size={16} /><span>{t("Start new chat")}</span>
            </DraftThreadButton>
            {studioShell && <div className={styles.sidebarSearch}>{searchWorkspace}</div>}
            {studioShell && data && <TaskActivity key={data.workspace.id} workspaceId={data.workspace.id}
              currentTaskStatus={currentTaskStatus} threads={data.threads} onVisit={item => {
                trip.follow(item);
                if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
              }} />}
          </nav>
          <PendingRequestsSidebar index={pendingRequests} refresh={refreshPendingRequests} workspaceId={data?.workspace.id} threads={data?.threads ?? []}
            onNavigate={(item, position) => {
              trip.follow(item, position);
              if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
            }} />
          <nav aria-label={historyLabel} className={clsx("sidebar-section", "threads-section", styles.history)}>
            <div className="sidebar-heading"><span>{historyLabel}</span>
              {Boolean(data?.threads.length) && <button type="button" className={styles.editTitles} aria-pressed={titleEditMode}
                aria-label={titleEditMode ? (locale === "zh" ? "完成编辑标题" : "Finish editing titles")
                  : (locale === "zh" ? "编辑会话标题" : "Edit conversation titles")}
                onClick={() => { if (titleEditMode) endTitleEditing(); else setTitleEditMode(true); }}>
                {titleEditMode ? (locale === "zh" ? "完成" : "Done") : (locale === "zh" ? "改名" : "Rename")}
              </button>}
            </div>
            {data?.threads.length === 0 && <p className={styles.emptyHistory}>
              {locale === "zh" ? "发出第一条消息后，可以在这里继续对话。" : "After your first message, you can pick up the conversation here."}
            </p>}
            {historyGroups.flatMap(({ period, threads }) => [
              historyGroups.length > 1 && <h3 key={period} className={styles.historyPeriod}>{periodLabels[period]}</h3>,
              ...threads.map(thread => <ConversationHistoryRow key={thread.id} thread={thread}
                active={surface === "studio" && thread.id === activeThreadId}
                editing={editingThreadId === thread.id} chooseToRename={titleEditMode}
                onStartEditing={setEditingThreadId} onFinishEditing={endTitleEditing}
                onSelect={selectThread} onUpdated={acceptThreadTitle} />),
            ])}
          </nav>
          <div className={styles.tools}>
            <button type="button" className={styles.disclosure} title={workspaceToolsLabel} aria-label={workspaceToolsLabel}
              aria-controls="workspace-tools" aria-expanded={sidebarOpen && workspacePagesOpen}
              onClick={() => {
                if (!sidebarOpen) { setSidebarOpen(true); setWorkspacePagesOpen(true); }
                else setWorkspacePagesOpen(open => !open);
              }}>
              <PanelsTopLeft size={16} /><span>{workspaceToolsLabel}</span><ChevronDown size={14} />
            </button>
            <nav id="workspace-tools" hidden={!sidebarOpen || !workspacePagesOpen} aria-label={workspaceToolsLabel}>
              {workspacePages.map(item => (
                <Link key={item.id} href={`/${item.id}`} className={clsx("nav-item", pathname === `/${item.id}` && "active")}
                  aria-current={pathname === `/${item.id}` ? "page" : undefined}
                  onClick={() => { if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false); }}>
                  <item.icon size={15} /><span>{t(item.label)}</span>
                </Link>
              ))}
            </nav>
          </div>
          {studioShell && <div className={styles.sidebarPreferences}>
            {settingsButton}<span>{switchLanguage}{themeButton}</span>
          </div>}
          {data && error && <div className={styles.refreshNotice} role="status">
            <span>{locale === "zh" ? "对话列表尚未更新" : "Chat list couldn’t refresh"}</span>
            <button type="button" disabled={loading} onClick={() => void refresh()}>{t("Try again")}</button>
          </div>}
        </aside>

        <section className="surface">
          {trip.current && <RequestTripBar trip={trip} index={pendingRequests} threads={data?.threads ?? []}
            refresh={refreshPendingRequests} visitingTask={studioLocation?.kind === "task"} />}
          {!data && loading && <div className="loading-state" role="status"><AlcuinMark className="pulse" size={36} /><p>{locale === "zh" ? "正在打开…" : "Opening…"}</p></div>}
          {!data && !loading && error && <div className={styles.offline} role="status">
            <WifiOff size={24} strokeWidth={1.5} aria-hidden />
            <h2>{studioShell ? (locale === "zh" ? "暂时无法打开对话" : "Couldn’t open your chats")
              : (locale === "zh" ? "暂时无法打开工作区" : "Couldn’t open the workspace")}</h2>
            <button className="button secondary" type="button" onClick={() => void refresh()}>{t("Try again")}</button>
          </div>}
          {data && view}
        </section>
      </div>

      {createAgentOpen && data && defaultChatAgent && (
        <NewAssistantDialog agents={data.agents} model={defaultChatAgent.definition.model}
          onClose={() => setCreateAgentOpen(false)} onCreated={enterCreatedAssistant} />
      )}

      {searchPanel && <WorkspaceSearch key={searchPanel.originHref} draftKey={surface === "studio" && searchPanel.draftKey === messageDraftKey ? messageDraftKey : null}
        originHref={searchPanel.originHref} restoreLauncher={searchPanel.selectedKey ? () => {
          const launcher = searchPanel.launcher?.isConnected ? searchPanel.launcher :
            searchPanel.fromFind ? document.querySelector<HTMLElement>("[data-find-in-chat]") : null;
          launcher?.focus({ preventScroll: true });
        } : undefined}
        activeThreadId={searchPanel.threadId} initialScope={searchPanel.scope} initialQuery={searchPanel.query}
        initialSelectedKey={searchPanel.selectedKey} initialSavedDepth={searchPanel.savedDepth} initialPicking={searchPanel.pickSaved}
        pages={nav} threads={data?.threads ?? []} onClose={closeSearch} onPage={navigate} onThread={selectThread}
        onMessage={(hit, query, scope, selectedKey, savedDepth) => {
          if (window.matchMedia("(max-width: 820px)").matches) setSidebarOpen(false);
          followSearch(hit, query, scope, selectedKey, savedDepth);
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
