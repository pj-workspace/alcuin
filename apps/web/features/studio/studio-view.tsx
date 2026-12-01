"use client";

import type { Agent, AttachmentPassageMessagePart, AttachmentPassagePointer, CitationReferencePointer, ArtifactSelection, ArtifactResource, ContextAssembly, ExecutionEvent, Extension, Rule, Skill, Thread, ThreadConfiguration } from "@alcuin/contracts";
import type { ProviderModelProfile, ProviderStatus, ReasoningEffort } from "@alcuin/sdk";
import {
  AudioLines,
  ImagePlus,
  Undo2,
  ArrowUp,
  ArrowUpRight,
  MessageCircleQuestion,
  ShieldCheck,
  ArrowDown,
  Brain,
  ChevronDown,
  Check,
  Clock3,
  Cpu,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  ListChecks,
  MessageSquare,
  Save,
  Sparkles,
  Square,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { ReactNode } from "react";
import { clsx } from "clsx";

import { alcuinApi } from "@/shared/lib/api";
import Link from "next/link";
import { messageReturnHref } from "./message-search-location";
import { PositionedMessageContext, StudioLocationLanding, type StudioLocation } from "./studio-location";
import { approvalRecords } from "./approvals/approval-model";
import { questionRecords } from "./questions/question-model";
import "./questions/question-entry.css";
import { imageGenerationScope } from "./media/image-generation-store";
import { promoteImageGenerationSession, useImageGenerationPhase } from "./media/image-generation-session";
import { ImageGenerationPanel } from "./media/image-generation-panel";
import { LiveVoicePanel } from "./media/live-voice-panel";
import { ParkedVoiceReview } from "./media/parked-voice-review";
import { voiceExcerptFile, type VoiceExcerpt } from "./media/voice-excerpt";
import { voiceReviews } from "./media/voice-review-store";
import { appendComposerInstruction } from "./composer-instruction";
import { SentImageEditContext } from "./attachments/sent-image-edit-context";
import { ConversationTimeline } from "@/features/studio/conversation-timeline";
import { StudioWelcome } from "@/features/studio/studio-welcome";
import { useTaskProposal } from "@/features/studio/tasks/use-task-proposal";
import { TaskProposalPanel } from "@/features/studio/tasks/task-proposal-panel";
import { ATTACHMENT_ACCEPT, ComposerAttachmentTray, useComposerAttachments, type AttachmentValidationIssue } from "@/features/studio/attachments";
import { CitationNavigationContext, useCitationNavigation } from "./citations/citation-navigation";
import { CitationFollowupContext } from "./citations/citation-followup";
import { DraftExcerpts } from "./message-excerpts";
import { CitationDraft } from "./citations/citation-draft";
import { ComposerPassage } from "./attachments/composer-passage";
import { PassageFollowupContext, PassageFollowupConflictError } from "./attachments/passage-followup";
import { canStagePassage, samePassage, composerDraftKey, composerDrafts, EMPTY_COMPOSER_DRAFT, sameCitation } from "./composer-draft-store";
import { CitationThreadContext } from "./citations/citation-document";
import type { CanvasCitationHandle, CanvasCitationPosition, CanvasRewriteTarget } from "./citations/canvas-citation-position";
import { draftDocumentReference, useRewriteDraft } from "./use-source-recovery";
import { ArtifactCanvas, isArtifactResource } from "@/features/studio/artifacts";
import { conversationDocumentsByRun, taskArtifactRefreshKey } from "@/features/studio/artifacts/artifact-workspace-model";
import { ExtensionUIBlocks } from "@/features/studio/extension-ui-blocks";
import { Toast } from "@/shared/components/ui";
import { skillDisplayName } from "@/shared/lib/customization";
import { isManualRuleAvailable, isSkillManuallySelectable } from "@/features/studio/context-ledger-model";
import { modelsForAgent, runProfileFromEvents, tierLabelKey } from "@/features/studio/run-profile-model";
import { usePinnedTurnScroll } from "@/features/studio/use-pinned-turn-scroll";
import { useThreadSession } from "@/features/studio/use-thread-session";
import { findTaskInteraction, requestsByRun } from "./tasks/task-interaction-location";
import { useTaskDocumentNavigation } from "./tasks/use-task-document-navigation";
import { TaskCanvas, type TaskCanvasLanding, TaskInlineStatus, interventionCommandForStatus, useTaskSession } from "@/features/studio/tasks";
import { resolveExtensionUIBlocks, type ResolvedExtensionUIBlock } from "@/features/extensions";
import { useI18n } from "@/shared/lib/i18n";
import { MobileComposerSettings } from "@/features/studio/mobile-composer-settings";
import { ComposerArtifactReference } from "@/features/studio/artifacts/artifact-reference";
import { artifactReferenceCopy, artifactReferenceError } from "@/features/studio/artifacts/artifact-reference-copy";

type CanvasTab = "artifact" | "task" | "trace" | "extensions" | "context";
type MobileSurface = "conversation" | "canvas";

export function StudioView({
  workspace,
  agent,
  extensions,
  skills,
  rules,
  providers = [],
  providerCatalogError = null,
  customizationError,
  activeThreadId,
  destination,
  activeThreadTitle,
  onMessageDraftChange,
  onThreadActivity,
  onThreadCreated,
  onRunCreated,
}: {
  workspace: { id: string; name: string };
  agent?: Agent;
  extensions: Extension[];
  skills: Skill[];
  rules: Rule[];
  providers?: ProviderStatus[];
  providerCatalogError?: string | null;
  customizationError: string | null;
  activeThreadId: string | null;
  destination?: StudioLocation | null;
  activeThreadTitle?: string;
  onMessageDraftChange?: (key: string | null) => void;
  onThreadActivity?: (threadId: string) => void;
  onThreadCreated: (thread: Thread) => void;
  onRunCreated: (runId: string) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const referenceCopy = artifactReferenceCopy(locale);
  const [documentReferenceError, setDocumentReferenceError] = useState<string | null>(null);
  const [locatingRewrite, setLocatingRewrite] = useState(false);
  const [reviewOrigin, setReviewOrigin] = useState<{ scope: string; runId: string } | null>(null);
  const citationReturnRef = useRef<CanvasCitationHandle>(null);
  const artifactPanelRef = useRef<HTMLDivElement>(null);
  const [referenceRefresh, setReferenceRefresh] = useState(0);
  const refreshCanvas = useCallback(() => setReferenceRefresh(value => value + 1), []);
  const [canvasResources, setCanvasResources] = useState<ArtifactResource[]>([]);
  const [canvasTab, setCanvasTab] = useState<CanvasTab>("artifact");
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [mobileSurface, setMobileSurface] = useState<MobileSurface>("conversation");
  const showConversation = useCallback(() => setMobileSurface("conversation"), []);
  const draftKey = composerDraftKey(workspace.id, agent?.id ?? "", activeThreadId);
  const imageKey = imageGenerationScope(workspace.id, agent?.id ?? "", activeThreadId);
  const imagePhase = useImageGenerationPhase(imageKey);
  const imageLabel = locale === "zh" ? "生成图片" : "Generate an image";
  const imageTitle = ({
    editing: imageLabel,
    generating: locale === "zh" ? "正在生成图片" : "Generating image",
    ready: locale === "zh" ? "查看生成的图片" : "View generated image",
    failed: locale === "zh" ? "图片生成失败，查看详情" : "Image generation failed, view details",
    restoring: locale === "zh" ? "正在恢复图片" : "Restoring image",
  })[imagePhase];
  const draft = useSyncExternalStore(composerDrafts.subscribe, () => composerDrafts.read(draftKey), () => EMPTY_COMPOSER_DRAFT);
  const selectedReference = draft.reference;
  const prompt = draft.text;
  const setPrompt = (value: string | ((current: string) => string)) => composerDrafts.writeText(draftKey, value);
  const [composerMode, setComposerMode] = useState<"chat" | "plan">("chat");
  const [confirmingPlan, setConfirmingPlan] = useState(false);
  const confirmationRef = useRef(false);
  const viewScopeRef = useRef({ agentId: agent?.id, threadId: activeThreadId });
  const createdThreadRef = useRef<string | null>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [modelOverride, setModelOverride] = useState<string | null>(null);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const approvalInFlight = useRef(false);
  const userSelectedCanvasRef = useRef(false);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const conversationKey = JSON.stringify([workspace.id, agent?.id, activeThreadId]);
  const imageAvailable = providers.some(provider => provider.image_generation === true);
  const imageTrigger = useRef<HTMLButtonElement>(null);
  const [imageScope, setImageScope] = useState<string | null>(null);
  useEffect(() => { setImageScope(null); }, [conversationKey]);
  const liveAvailable = providers.some(provider => provider.realtime_voice === true);
  const [liveScope, setLiveScope] = useState<string | null>(null);
  const reviewTrigger = useRef<HTMLButtonElement>(null);
  const reviews = useSyncExternalStore(voiceReviews.subscribe, () => voiceReviews.read(conversationKey), () => voiceReviews.read(conversationKey));
  const attachmentController = useComposerAttachments(conversationKey);
  const promoteAttachments = attachmentController.promoteScope;
  const canReturnToComparison = canvasTab === "artifact" && reviewOrigin?.scope === draftKey;
  const hostContext = useMemo(() => ({}), []);
  const handleThreadCreated = useCallback((thread: Thread) => {
    const target = JSON.stringify([workspace.id, thread.agent_id, thread.id]);
    const targetDraft = composerDraftKey(workspace.id, thread.agent_id, thread.id);
    composerDrafts.promote(draftKey, targetDraft);
    promoteImageGenerationSession(imageKey, imageGenerationScope(thread.workspace_id, thread.agent_id, thread.id));
    promoteAttachments(conversationKey, target);
    setLiveScope(current => current === conversationKey ? target : current);
    createdThreadRef.current = thread.id;
    onThreadCreated(thread);
  }, [conversationKey, draftKey, imageKey, workspace.id, onThreadCreated, promoteAttachments, setLiveScope]);
  const session = useThreadSession({
    agent,
    threadId: activeThreadId,
    hostContext,
    onThreadCreated: handleThreadCreated,
    onRunCreated,
  });
  const { state } = session;
  const quotedTurn = destination?.kind === "message" && destination.quote
    ? state.turns.find(turn => turn.runId === destination.runId) : undefined;
  const quoteText = destination?.kind === "message" && destination.speaker === "user" ? quotedTurn?.input : quotedTurn?.assistantText;
  const refreshThread = session.refresh;
  const proposal = useTaskProposal({ agentId: agent?.id, threadId: state.thread?.id ?? activeThreadId, ensureThread: session.ensureThread });
  const hasProposal = proposal.phase !== "idle"
    && proposal.scope?.agentId === agent?.id
    && proposal.scope?.threadId === activeThreadId;
  const planning = proposal.phase === "generating";
  const taskSession = useTaskSession({
    threadId: state.thread?.id ?? activeThreadId,
    ensureThread: session.ensureThread,
  });
  const activeTask = taskSession.activeTask;
  const [dismissedLocation, setDismissedLocation] = useState<StudioLocation | null>(null);
  const linkedId = destination && destination.kind !== "message" && destination.threadId === activeThreadId
    && dismissedLocation !== destination ? destination.taskId : undefined;
  const linkedSession = useTaskSession({
    threadId: linkedId && taskSession.state.phase === "ready" && linkedId !== taskSession.task?.id ? activeThreadId : null,
    targetTaskId: linkedId,
    workspaceId: workspace.id,
    ensureThread: session.ensureThread,
  });
  const linkedTask = linkedId && linkedSession.task?.id === linkedId && linkedSession.task.thread_id === activeThreadId
    && linkedSession.task.workspace_id === workspace.id && findTaskInteraction(linkedSession.task, destination);
  const canvasSession = linkedTask ? linkedSession : taskSession;
  const taskQuestions = canvasSession.task?.clarifications;
  const taskApprovals = canvasSession.task?.approvals;
  const canvasQuestions = useMemo(() => requestsByRun(taskQuestions), [taskQuestions]);
  const canvasApprovals = useMemo(() => requestsByRun(taskApprovals), [taskApprovals]);
  const taskDestination = destination !== dismissedLocation && canvasSession.task?.workspace_id === workspace.id
    ? findTaskInteraction(canvasSession.task, destination) : undefined;
  const [taskLanding, setTaskLanding] = useState<TaskCanvasLanding | null>(null);
  const selectTaskStep = canvasSession.selectStep;
  const targetRequestId = taskDestination?.id;
  const targetStepId = taskDestination?.step_id;
  useEffect(() => {
    if (!targetRequestId || !targetStepId) return;
    userSelectedCanvasRef.current = true;
    setCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
    selectTaskStep(targetStepId);
    setTaskLanding(destination?.kind === "approval"
      ? { approvalId: targetRequestId, stepId: targetStepId }
      : { inputId: targetRequestId, stepId: targetStepId });
  }, [destination, targetRequestId, targetStepId, selectTaskStep]);
  const threadWithInput = state.turns.length > 0 ? state.thread?.id : undefined;
  const taskThreadId = taskSession.task?.thread_id;
  const taskId = taskSession.task?.id;
  useEffect(() => {
    const changedThreadId = taskThreadId ?? threadWithInput;
    if (changedThreadId) onThreadActivity?.(changedThreadId);
  }, [threadWithInput, state.activeRunId, taskId, taskThreadId, onThreadActivity]);
  const taskCanAcceptGuidance = Boolean(activeTask && interventionCommandForStatus(activeTask.status));
  const running = session.running;
  const blocked = session.blocked;
  const taskHydrating = taskSession.state.phase === "loading";
  const composerBlocked = (activeTask ? taskSession.busy : blocked || taskHydrating) || planning || confirmingPlan;
  const taskAttachmentConflict = Boolean(activeTask && attachmentController.items.length > 0);
  const taskAttachmentMessage = locale === "zh"
    ? "任务引导暂不支持附件；附件仍保留在输入框，请移除后发送引导，或先停止任务再作为普通消息发送。"
    : "Task guidance cannot include attachments yet. They remain in the composer; remove them to guide the Task, or stop the Task and send a normal message.";
  const latestTurn = state.turns.at(-1);
  const canStop = !activeTask && Boolean(state.activeRunId) && blocked;
  const stopping = canStop && Boolean(state.stop?.pending);
  const sendButtonLabel = activeTask
    ? (locale === "zh" ? "引导当前任务" : "Guide current Task")
    : state.phase === "waiting_for_input"
    ? t("Answer the question above or choose to skip")
    : state.phase === "waiting_for_approval"
    ? t("Resolve approval before sending another message")
    : composerMode === "plan"
    ? (locale === "zh" ? "生成任务计划" : "Generate task plan")
    : t(blocked ? "Agent is running" : "Send message");
  const questionThreadId = activeThreadId && state.thread?.id === activeThreadId &&
    state.thread.workspace_id === workspace.id && state.thread.agent_id === agent?.id ? activeThreadId : null;
  const stageEnabled = Boolean(questionThreadId && !composerBlocked && !activeTask && !hasProposal && composerMode === "chat");
  const messageStageEnabled = Boolean(agent && (questionThreadId || !activeThreadId) && !composerBlocked && !activeTask && !hasProposal && composerMode === "chat");
  useLayoutEffect(() => {
    onMessageDraftChange?.(messageStageEnabled ? draftKey : null);
    return () => onMessageDraftChange?.(null);
  }, [messageStageEnabled, draftKey, onMessageDraftChange]);
  const stageScope = useRef<string | null>(null);
  useLayoutEffect(() => {
    stageScope.current = stageEnabled ? draftKey : null;
    return () => { stageScope.current = null; };
  }, [stageEnabled, draftKey]);
  const passageActions = useMemo(() => {
    if (!stageEnabled || !questionThreadId) return null;
    function conflict() {
      const current = composerDrafts.read(draftKey).passagePointer;
      if (!current) return false;
      throw new PassageFollowupConflictError(locale === "zh" ? `草稿已引用「${current.name}」中的段落。要换成当前选中的段落吗？` :
        `Your draft includes a passage from “${current.name}”. Replace it with the selected passage?`, current);
    }
    function stageVerified(part: AttachmentPassageMessagePart, replacing?: AttachmentPassagePointer) {
      if (stageScope.current !== draftKey) return false;
      if (!composerDrafts.stagePassage(draftKey, part, replacing)) return conflict();
      flushSync(() => setMobileSurface("conversation"));
      return true;
    }
    return {
      stageVerified,
      async stage(pointer: AttachmentPassagePointer, signal: AbortSignal, replacing?: AttachmentPassagePointer) {
        if (signal.aborted || stageScope.current !== draftKey) return false;
        if (!canStagePassage(composerDrafts.read(draftKey).passagePointer, pointer, replacing)) return conflict();
        const part = await alcuinApi.previewAttachmentPassage(questionThreadId, pointer, signal);
        return !signal.aborted && samePassage(pointer, part) && stageVerified(part, replacing);
      },
      focusComposer() { if (stageScope.current === draftKey) promptRef.current?.focus(); },
    };
  }, [stageEnabled, questionThreadId, draftKey, locale]);
  const citationActions = useMemo(() => stageEnabled ? {
    stage(pointer: CitationReferencePointer) {
      if (stageScope.current !== draftKey) return false;
      if (!composerDrafts.addCitation(draftKey, pointer)) {
        throw new Error(locale === "zh" ? "一次最多比较 4 条来源，可以先移除一条。" : "Compare up to four sources at a time. Remove one to add another.");
      }
      flushSync(() => setMobileSurface("conversation"));
      return true;
    },
    has(pointer: CitationReferencePointer) { return draft.citations.some(item => sameCitation(item.pointer, pointer)); },
    focusComposer() { if (stageScope.current === draftKey) promptRef.current?.focus(); },
  } : null, [stageEnabled, draftKey, locale, draft.citations]);
  const hasCitations = draft.citations.length > 0 || draft.messages.length > 0;
  const citationBlockReason = !hasCitations ? null : activeTask || composerMode === "plan"
    ? (locale === "zh" ? "请先移除提问来源，再进入任务。" : "Remove the question sources to continue with a task.")
    : (draft.citations.length > 0 && !questionThreadId) || draft.citations.some(item => !item.snapshot) || draft.messages.some(item => !item.snapshot)
      ? (locale === "zh" ? "请等来源加载完成，或移除无法加载的来源。" : "Wait for the sources to load, or remove an unavailable source.") : null;
  const waitingTurn = questionThreadId && !activeTask && !stopping && latestTurn?.runId === state.activeRunId
    && latestTurn?.status === state.phase ? latestTurn : undefined;
  const pendingQuestion = waitingTurn?.status === "waiting_for_input"
    ? questionRecords(waitingTurn.events, waitingTurn.status).find(record => record.state === "pending") : undefined;
  const pendingApproval = waitingTurn?.status === "waiting_for_approval"
    ? approvalRecords(waitingTurn.events, waitingTurn.status).find(record => record.state === "pending") : undefined;
  const pendingRequest = pendingApproval ?? pendingQuestion;
  const requestAction = pendingApproval
    ? (locale === "zh" ? "查看操作" : "Review action")
    : (locale === "zh" ? "前往回答" : "Go to question");
  const activeEvents = latestTurn?.events ?? [];
  const effectiveRunProfile = runProfileFromEvents(activeEvents);
  const modelProfiles = useMemo(
    () => agent ? modelsForAgent(providers, agent.definition.model.provider) : [],
    [agent, providers],
  );
  const displayedModelValue = activeTask
    ? activeTask.model_override ?? ""
    : running
    ? effectiveRunProfile.model ?? modelOverride ?? agent?.definition.model.model ?? ""
    : modelOverride ?? "";
  const displayedReasoningValue = activeTask
    ? activeTask.reasoning_effort ?? ""
    : running
    ? effectiveRunProfile.reasoningEffort ?? reasoningEffort ?? ""
    : reasoningEffort ?? "";
  const selectedModel = modelProfiles.find((profile) => profile.id === ((activeTask ? activeTask.model_override : modelOverride) ?? agent?.definition.model.model));
  const supportedReasoningEfforts = selectedModel?.reasoning_efforts;
  const hasImageAttachment = attachmentController.items.some((item) => item.kind === "image");
  const imageModelMismatch = hasImageAttachment && Boolean(selectedModel && !selectedModel.input_modalities.includes("image"));
  const sourceRunStatus = useCallback((id: string) => {
    const status = state.turns.find(turn => turn.runId === id)?.status;
    return status === "submitting" ? undefined : status;
  }, [state.turns]);
  const recovery = useRewriteDraft(draftKey, draft.rewriteSource, selectedReference, workspace.id, questionThreadId, sourceRunStatus);
  const recovering = Boolean(draft.rewriteSource && !selectedReference);
  const recoveryReason = !recovering ? null : recovery.issue?.changed
    ? (locale === "zh" ? "文档已变更，请重新选择段落。" : "The document changed. Select the passage again.")
    : recovery.issue ? (locale === "zh" ? "暂时无法恢复这份文档。" : "This document could not be restored.")
    : (locale === "zh" ? "正在恢复所选段落…" : "Restoring the selected passage…");
  const passageBlockReason = draft.passagePointer && (!draft.passage || !questionThreadId)
    ? (locale === "zh" ? "请恢复或移除段落引用后再发送" : "Restore or remove the passage before sending")
    : draft.passagePointer && (activeTask || composerMode === "plan")
    ? (locale === "zh" ? "请移除段落引用后继续任务" : "Remove the passage to continue with a Task")
    : null;
  const attachmentBlockReason = recoveryReason ?? citationBlockReason ?? passageBlockReason ?? (taskAttachmentConflict
    ? taskAttachmentMessage
    : attachmentController.busy
    ? t("Wait for attachments to finish")
    : attachmentController.hasErrors
      ? t("Retry or remove failed attachments")
      : imageModelMismatch
        ? t("The selected model does not support image input")
        : null);
  const modelControlOptions = [
    { value: "", label: t("Agent default"), shortLabel: t("Default") },
    ...modelProfiles.map((profile) => ({ value: profile.id, label: modelProfileLabel(profile, t) })),
  ];
  if ((running || activeTask) && displayedModelValue && !modelControlOptions.some((option) => option.value === displayedModelValue)) {
    modelControlOptions.push({ value: displayedModelValue, label: displayedModelValue });
  }
  const reasoningControlOptions = [
    { value: "", label: t("Agent default"), shortLabel: t("Default") },
    ...(["none", "low", "medium", "high"] as const).map((effort) => ({
      value: effort,
      label: t(reasoningLabelKey(effort)),
      disabled: !running && Boolean(supportedReasoningEfforts && !supportedReasoningEfforts.includes(effort)),
    })),
  ];
  const turnKey = `${state.thread?.id ?? "new"}:${latestTurn?.id ?? "empty"}`;
  const { anchorRef, endRef, scrollRef: timelineRef, readingOriginRef, spacerPx, canJumpToLatest, jumpToLatest, holdPosition } = usePinnedTurnScroll(
    turnKey,
    activeEvents.length + (running ? 1 : 0),
  );


  const showJumpToLatest = canJumpToLatest && !pendingRequest;

  function goToPendingRequest() {
    const container = timelineRef.current;
    if (!container || !pendingRequest || !state.activeRunId) return;
    const turn = container.querySelector(`[data-run-id="${CSS.escape(state.activeRunId)}"]`);
    const id = CSS.escape(pendingRequest.id);
    const selector = pendingApproval ? `.action-confirmation[data-approval-id="${id}"]` : `.agent-question[data-question-id="${id}"]`;
    const card = turn?.querySelector<HTMLElement>(selector + '[data-state="pending"]');
    const heading = card?.querySelector<HTMLElement>(pendingApproval ? ".action-confirmation-heading [role=status]" : ".agent-question-prompt");
    if (!card || !heading) return;
    const frame = container.getBoundingClientRect();
    const target = card.getBoundingClientRect();
    const answer = pendingQuestion ? card.querySelector<HTMLTextAreaElement>("textarea:not(:disabled)") : null;
    const focusTarget = answer && answer.getBoundingClientRect().bottom - target.top + 24 <= frame.height ? answer : heading;
    focusTarget.focus({ preventScroll: true });
    if (target.top >= frame.top && target.bottom <= frame.bottom) return;
    container.scrollTo({
      top: container.scrollTop + target.top - frame.top - 12,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }

  const artifactEvent = useMemo(() => {
    for (const turn of [...state.turns].reverse()) {
      const event = [...turn.events].reverse().find((item) => item.type === "artifact.updated");
      if (event) return event;
    }
    return undefined;
  }, [state.turns]);
  const eventArtifacts = useMemo(() => {
    const resources = new Map<string, unknown>();
    for (const turn of state.turns) for (const event of turn.events) {
      const artifact = event.type === "artifact.updated" ? event.payload.artifact : undefined;
      if (isArtifactResource(artifact)) { resources.delete(artifact.id); resources.set(artifact.id, artifact); }
    }
    return [...resources.values()];
  }, [state.turns]);
  const conversationDocuments = useMemo(() => conversationDocumentsByRun(canvasResources, workspace.id, state.thread?.id ?? activeThreadId), [canvasResources, workspace.id, state.thread?.id, activeThreadId]);
  const artifactBelongsToLatestTurn = Boolean(latestTurn?.runId && artifactEvent?.run_id === latestTurn.runId);
  const artifactCitationEvents = useMemo(() => state.turns.flatMap((turn) => turn.events.filter((event) => event.type === "citation.created")), [state.turns]);
  const artifactEnabled = String(agent?.definition.output_schema.type ?? "artifact") === "artifact";

  useEffect(() => {
    const previous = viewScopeRef.current;
    const changed = previous.agentId !== agent?.id || previous.threadId !== activeThreadId;
    const ownCreatedThread = previous.agentId === agent?.id && previous.threadId === null
      && createdThreadRef.current === activeThreadId;
    // Keep an in-flight first message until acceptance, but never carry an
    // unsent instruction about one document into another conversation.
    if (changed && !ownCreatedThread) {
      setLiveScope(null);
    }
    if (changed) createdThreadRef.current = null;
    viewScopeRef.current = { agentId: agent?.id, threadId: activeThreadId };
    confirmationRef.current = false;
    setConfirmingPlan(false);
    setDocumentReferenceError(null);
  }, [agent?.id, activeThreadId]);

  useEffect(() => {
    userSelectedCanvasRef.current = false;
    setCanvasOpen(false);
    setCanvasTab("artifact");
    setMobileSurface("conversation");
  // Reset when navigation changes, not when the requested thread finishes hydrating.
  // A late response must not undo the user's panel selection made while loading.
  }, [activeThreadId]);

  useEffect(() => {
    setModelOverride(null);
    setReasoningEffort(null);
  }, [agent?.id]);

  useEffect(() => {
    if (!artifactEnabled || !artifactBelongsToLatestTurn || userSelectedCanvasRef.current) return;
    setCanvasTab("artifact");
    setCanvasOpen(true);
  }, [artifactEnabled, artifactBelongsToLatestTurn]);

  useEffect(() => {
    if (taskSession.task || hasProposal || canvasTab !== "task") return;
    setCanvasTab("artifact");
  }, [canvasTab, taskSession.task, hasProposal]);

  useEffect(() => {
    if (!hasProposal) return;
    setCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  }, [hasProposal, activeThreadId]);

  useEffect(() => {
    const input = promptRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
  }, [prompt]);
  const extensionBlocks = useMemo(
    () => agent ? resolveExtensionUIBlocks(agent, extensions) : [],
    [agent, extensions],
  );
  const contextSkillCount = useMemo(() => {
    const enabledVersions = new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.current_version_id));
    return (agent?.definition.skills ?? []).filter((binding) => enabledVersions.has(binding.skill_version_id)).length;
  }, [agent, skills]);
  const contextRuleCount = useMemo(() => {
    const boundVersions = new Set((agent?.definition.rules ?? []).map((binding) => binding.rule_version_id));
    return new Set(rules.filter((rule) => rule.enabled && (rule.scope === "workspace" || boundVersions.has(rule.current_version_id))).map((rule) => rule.current_version_id)).size;
  }, [agent, rules]);
  const openContextLedger = () => {
    userSelectedCanvasRef.current = true;
    setCanvasTab("context");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  };

  const selectCanvasTab = (tab: CanvasTab) => {
    userSelectedCanvasRef.current = true;
    setCanvasTab(tab);
  };

  const openTaskCanvas = () => {
    setDismissedLocation(destination ?? null);
    const pending = taskSession.task?.clarifications?.find(item => item.status === "pending");
    const approval = taskSession.task?.approvals?.find(item => item.state === "pending");
    if (approval) {
      taskSession.selectStep(approval.step_id);
      setTaskLanding({ approvalId: approval.id, stepId: approval.step_id });
    } else if (pending) {
      taskSession.selectStep(pending.step_id);
      setTaskLanding({ inputId: pending.id, stepId: pending.step_id });
    }
    selectCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  };

  const openCanvas = () => {
    setCanvasOpen(true);
    setMobileSurface("canvas");
  };

  const closeCanvas = () => {
    setCanvasOpen(false);
    setMobileSurface("conversation");
  };

  const toastTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const showToast = useCallback((message: string) => {
    window.clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);
  const taskReader = useTaskDocumentNavigation({
    workspaceId: workspace.id, threadId: state.thread?.id ?? activeThreadId, taskId: canvasSession.task?.id,
    readingTask: canvasTab === "task" && canvasOpen, zh: locale === "zh", documentHandle: citationReturnRef,
    panel: artifactPanelRef, notify: showToast,
    showDocument() { setReviewOrigin(null); selectCanvasTab("artifact"); openCanvas(); },
    showTask(tab, stepId) {
      if (tab === "plan") canvasSession.selectStep(stepId);
      setTaskLanding({ documentTab: tab });
      selectCanvasTab("task");
      openCanvas();
    },
  });
  const clearTaskDocumentOrigin = taskReader.clear;
  const openRewriteDocument = useCallback((artifactId: string, target?: CanvasRewriteTarget, originRunId?: string) => {
    const result = flushSync(() => {
      clearTaskDocumentOrigin();
      const selected = citationReturnRef.current?.selectDocument(artifactId, target) ?? "missing";
      userSelectedCanvasRef.current = true;
      setCanvasTab("artifact");
      setCanvasOpen(true);
      setMobileSurface("canvas");
      setReviewOrigin(originRunId ? { scope: draftKey, runId: originRunId } : null);
      if (!target) setReferenceRefresh(value => value + 1);
      return selected;
    });
    artifactPanelRef.current?.focus({ preventScroll: true });
    if (result === "editing") showToast(locale === "zh" ? "请先处理画布中打开的草稿，再查看原文。" : "Finish editing or keep your open draft before viewing the saved document.");
    if (result === "missing") showToast(locale === "zh" ? "这份文档暂时无法打开。" : "This document is currently unavailable.");
  }, [clearTaskDocumentOrigin, draftKey, locale, showToast]);

  function returnToComparison() {
    if (reviewOrigin?.scope !== draftKey) return;
    const trigger = timelineRef.current?.querySelector<HTMLButtonElement>(
      `button[data-rewrite-review="${CSS.escape(reviewOrigin.runId)}"]`,
    );
    flushSync(() => {
      setMobileSurface("conversation");
      setReviewOrigin(null);
    });
    if (!trigger?.isConnected) {
      showToast(locale === "zh" ? "请在对话中重新打开这次改写。" : "Reopen this change from the conversation.");
      return;
    }
    trigger.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    trigger.focus({ preventScroll: true });
    trigger.click();
  }
  const returnToCanvas = (position: CanvasCitationPosition, anchor: HTMLElement) => {
    const editNotice = locale === "zh" ? "请先保存或保留画布草稿，再返回原引用。" : "Save or keep your canvas draft before returning to the citation.";
    const result = flushSync(() => {
      const selected = citationReturnRef.current?.selectForReturn(position, anchor) ?? "missing";
      if (selected !== "editing") {
        selectCanvasTab("artifact");
        openCanvas();
      }
      return selected;
    });
    if (result === "editing") {
      showToast(editNotice);
      return false;
    }
    if (result === "missing") {
      showToast(locale === "zh" ? "原文档已不可用，已返回画布。" : "The original document is unavailable. You’re back in the canvas.");
    } else {
      setToast(message => message === editNotice ? null : message);
    }
    artifactPanelRef.current?.focus({ preventScroll: true });
    return true;
  };
  const origin = useCitationNavigation(JSON.stringify([draftKey, turnKey]), questionThreadId, timelineRef, readingOriginRef, setMobileSurface, returnToCanvas, () => {
    selectCanvasTab("task");
    openCanvas();
  });
  const copyResponse = useCallback(async (text: string) => { await navigator.clipboard.writeText(text); showToast(t("Response copied")); }, [showToast, t]);

  function attachVoiceSource(excerpt: VoiceExcerpt) {
    const [issue] = attachmentController.addFiles([voiceExcerptFile(excerpt, locale)]);
    return issue ? attachmentIssueMessage(issue, t) : null;
  }

  async function submit(input = prompt) {
    const value = input.trim();
    const submissionScope = viewScopeRef.current;
    const stillInSubmission = () => viewScopeRef.current.agentId === submissionScope.agentId
      && (viewScopeRef.current.threadId === submissionScope.threadId || submissionScope.threadId === null);
    if (recovering || citationBlockReason || passageBlockReason || ((hasCitations || draft.passagePointer) && !value)) return;
    if (selectedReference && !value) { setDocumentReferenceError("Add an instruction for this document before sending."); return; }
    if ((!value && attachmentController.items.length === 0) || !agent) return;
    if (planning || confirmingPlan) return;
    if (selectedReference && (activeTask || composerMode === "plan")) { setDocumentReferenceError("Document references are available in Chat, not in a Task or plan."); return; }
    if (!activeTask && composerMode === "plan") { await createTaskFromPrompt(); return; }
    if (activeTask) {
      if (!value || taskSession.busy) return;
      if (attachmentController.items.length > 0) {
        showToast(taskAttachmentMessage);
        return;
      }
      if (!taskCanAcceptGuidance) {
        showToast(locale === "zh" ? "任务正在切换执行边界，请从任务控制条开始或继续后再发送引导。" : "The Task is changing execution boundaries. Start or resume it before sending guidance.");
        return;
      }
      try {
        await taskSession.intervene(value);
        setPrompt("");
        openTaskCanvas();
      } catch (error) {
        showToast(error instanceof Error ? error.message : (locale === "zh" ? "任务引导失败" : "Unable to guide Task"));
      }
      return;
    }
    if (blocked || taskHydrating) return;
    if (attachmentBlockReason) {
      showToast(attachmentBlockReason);
      return;
    }
    try {
      setDocumentReferenceError(null);
      await session.send(value, attachmentController.readyResources, {
        runOptions: { modelOverride, reasoningEffort },
        passageReference: draft.passage ?? undefined,
        messageReferences: draft.messages.flatMap(item => item.snapshot ? [item.snapshot] : []),
        citationReferences: draft.citations.flatMap(item => item.snapshot ? [item.snapshot] : []),
        artifactReferences: selectedReference ? [selectedReference] : [],
        onRunAccepted: (run) => {
          const acceptedKey = composerDraftKey(workspace.id, agent.id, run.thread_id);
          attachmentController.clearAccepted(attachmentController.readyResources.map(item => item.id), JSON.stringify([workspace.id, agent.id, run.thread_id]));
          if (selectedReference && composerDrafts.read(acceptedKey).reference === selectedReference) composerDrafts.setDocument(acceptedKey, null);
          if (composerDrafts.read(acceptedKey).revision === draft.revision) {
            composerDrafts.writeText(acceptedKey, "");
            if (draft.passagePointer) composerDrafts.removePassage(acceptedKey, draft.passagePointer);
            composerDrafts.removeMessages(acceptedKey, draft.messages);
            composerDrafts.removeCitations(acceptedKey, draft.citations);
          }
        },
        onAccepted: () => setDocumentReferenceError(null),
      });
    } catch (error) {
      if (!stillInSubmission()) return;
      const referenceError = artifactReferenceError(error);
      if (referenceError) {
        setDocumentReferenceError(referenceError);
        setReferenceRefresh((value) => value + 1);
      }
      else showToast(error instanceof Error ? error.message : t("Run failed"));
    }
  }

  async function createTaskFromPrompt() {
    const value = prompt.trim();
    if (recovering || hasCitations || draft.passagePointer || !value || activeTask || taskSession.busy || blocked || planning || confirmingPlan) return;
    if (selectedReference) { setDocumentReferenceError("Document references are available in Chat, not in a Task or plan."); return; }
    if (attachmentController.items.length > 0) {
      showToast(locale === "zh" ? "创建任务前请先移除附件；附件仍保留在输入框中。" : "Remove attachments before creating a Task. They remain in the composer.");
      return;
    }
    try {
      openTaskCanvas();
      await proposal.generate(value, {
        model_override: modelOverride,
        reasoning_effort: reasoningEffort,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : (locale === "zh" ? "创建任务失败" : "Unable to create Task"));
    }
  }

  function useDocumentInConversation(artifact: ArtifactResource, instruction?: string, selection?: ArtifactSelection) {
    if (!agent || composerBlocked || activeTask || composerMode !== "chat" || artifact.workspace_id !== workspace.id || artifact.thread_id !== activeThreadId || state.thread?.id !== activeThreadId) return;
    const sourceStatus = state.turns.find((turn) => turn.runId === artifact.source_run_id)?.status;
    composerDrafts.setDocument(draftKey, {
      ...draftDocumentReference(artifact, sourceStatus === "submitting" ? undefined : sourceStatus),
      ...(selection ? { selection } : {}),
    });
    setDocumentReferenceError(null);
    flushSync(() => {
      if (instruction) setPrompt(text => selection && text.trim() ? text : appendComposerInstruction(text, instruction));
      setMobileSurface("conversation");
    });
    promptRef.current?.focus();
  }

  async function confirmPlan() {
    if (recovering || hasCitations || draft.passagePointer || !proposal.draft || confirmationRef.current || activeTask || blocked || taskSession.busy) return;
    const viewScope = viewScopeRef.current;
    confirmationRef.current = true;
    setConfirmingPlan(true);
    try {
      const created = await taskSession.createTask(proposal.draft.goal, false, proposal.profile, proposal.draft.steps.map(({ title, description }) => ({ title, description })));
      if (viewScopeRef.current !== viewScope) return;
      proposal.cancel();
      setPrompt("");
      setComposerMode("chat");
      openTaskCanvas();
      await taskSession.sendCommand("start", undefined, undefined, created.id);
    } catch (error) {
      if (viewScopeRef.current !== viewScope || (error instanceof DOMException && error.name === "AbortError")) return;
      showToast(error instanceof Error ? error.message : (locale === "zh" ? "启动任务失败，计划已保留" : "Couldn’t start the Task. Your plan is preserved."));
    } finally { if (viewScopeRef.current === viewScope) { confirmationRef.current = false; setConfirmingPlan(false); } }
  }

  function controlTask(command: "start" | "pause" | "resume" | "cancel" | "retry", stepId?: string) {
    void taskSession.sendCommand(command, stepId).catch((error) => {
      showToast(error instanceof Error ? error.message : (locale === "zh" ? "任务操作失败" : "Task action failed"));
    });
  }

  async function submitExtensionAction(
    resolved: ResolvedExtensionUIBlock,
    tool: string,
    arguments_: Record<string, unknown>,
  ) {
    if (!agent || blocked) return;
    setMobileSurface("conversation");
    try {
      await session.runTool({
        label: `${resolved.block.title} · declarative extension action`,
        tool,
        arguments: arguments_,
        extensionManifestId: resolved.manifestId,
        uiBlockId: resolved.block.id,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : t("Extension action failed"));
    }
  }

  function addFiles(files: FileList | File[] | null) {
    if (!files) return;
    if (activeTask) {
      showToast(taskAttachmentMessage);
      return;
    }
    if (composerBlocked) return;
    const issues = attachmentController.addFiles(files);
    if (issues.length > 0) showToast(attachmentIssueMessage(issues[0]!, t));
    if (attachmentInputRef.current) attachmentInputRef.current.value = "";
  }

  const handleDragEnter = (event: React.DragEvent<HTMLDivElement>) => {
    if (composerBlocked || activeTask || !event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setDragActive(true);
  };
  const handleDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!dragActive) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };
  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (composerBlocked || activeTask) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    addFiles(event.dataTransfer.files);
  };

  const onDecision = useCallback(async (runId: string, approvalId: string, decision: "approved" | "denied", note?: string) => {
    if (approvalInFlight.current) return;
    approvalInFlight.current = true;
    setApprovalBusy(true);
    try {
      await alcuinApi.decideApproval(runId, approvalId, decision, note);
      await onRunCreated(runId);
      await refreshThread();
      showToast(t(decision === "approved" ? "Your permission was recorded" : "This action was declined"));
    } catch (error) {
      // The server may have saved the decision before the connection failed.
      // Refresh first so the user cannot unknowingly submit it twice.
      await refreshThread();
      throw error;
    } finally {
      approvalInFlight.current = false;
      setApprovalBusy(false);
    }
  }, [onRunCreated, refreshThread, showToast, t]);

  const onAnswer = useCallback(async (runId: string, inputId: string, answer: string, skip: boolean) => {
    const view = viewScopeRef.current;
    try {
      await alcuinApi.answerInput(runId, inputId, answer, skip);
      if (viewScopeRef.current === view) await onRunCreated(runId);
    } finally {
      // Reconcile an uncertain network response in the conversation where it was submitted.
      if (viewScopeRef.current === view) await refreshThread();
    }
  }, [onRunCreated, refreshThread]);

  if (!agent) return null;

  const changeModel = (value: string) => {
    const next = value || null;
    setModelOverride(next);
    const profile = modelProfiles.find((candidate) => candidate.id === (next ?? agent.definition.model.model));
    if (reasoningEffort && profile && !profile.reasoning_efforts.includes(reasoningEffort)) setReasoningEffort(null);
  };

  const inlineTaskStatus = <TaskInlineStatus
    projection={taskSession.state.projection} phase={taskSession.state.phase}
    pendingCommands={taskSession.state.pendingCommands} onCommand={controlTask}
    onOpen={() => {
      openTaskCanvas();
      if (taskSession.task?.status === "completed" && taskSession.task.result) setTaskLanding({ resultTaskId: taskSession.task.id });
    }}
  />;
  const backToTask = canvasTab === "artifact" && taskReader.hasOrigin && !canReturnToComparison;
  return (
    <CitationThreadContext.Provider value={questionThreadId}><CitationNavigationContext.Provider value={origin.navigation}><CitationFollowupContext.Provider value={citationActions}><PassageFollowupContext.Provider value={passageActions}>
    <div className={clsx("studio-layout", !canvasOpen && "canvas-closed")}>
      <div className="mobile-studio-switch" role="tablist" aria-label={t("Studio panel")}>
        <button id="mobile-conversation-tab" role="tab" aria-controls="studio-conversation-panel" aria-selected={mobileSurface === "conversation"} className={clsx(mobileSurface === "conversation" && "active")} onClick={() => {
          if (mobileSurface === "canvas" && pendingRequest) {
            flushSync(showConversation);
            goToPendingRequest();
          } else showConversation();
        }}>{t("Chat")}{pendingRequest && mobileSurface === "canvas" && <span className="question-tab-label">{pendingApproval
          ? (locale === "zh" ? "待确认" : "Needs review") : (locale === "zh" ? "待回答" : "Needs an answer")}</span>}</button>
        <button id="mobile-canvas-tab" role="tab" aria-controls="studio-canvas-panel" aria-selected={mobileSurface === "canvas"} className={clsx(mobileSurface === "canvas" && "active")} onClick={() => { setCanvasOpen(true); setMobileSurface("canvas"); }}>{t("Canvas")}</button>
      </div>
      <section id="studio-conversation-panel" role="tabpanel" aria-labelledby="mobile-conversation-tab" className={clsx("conversation-pane", mobileSurface !== "conversation" && "mobile-surface-hidden")}>
        <header className="surface-header conversation-header">
          <div><div className="eyebrow"><span className="live-dot" />{t(agent.status === "published" ? "Published agent" : "Draft agent")}</div><h1>{agent.name}</h1></div>
          <div className="header-actions">
            <button className="button secondary canvas-toggle" onClick={() => canvasOpen ? closeCanvas() : openCanvas()}>
              {canvasOpen ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
              {t(canvasOpen ? "Close canvas" : "Open canvas")}
            </button>
            <button className="button secondary" onClick={openContextLedger}>{t("Context ledger")}<ChevronDown size={13} /></button>
          </div>
        </header>

        <div className="conversation-scroll" data-awaiting-answer={pendingRequest ? true : undefined} ref={timelineRef} tabIndex={0} role="region" aria-label={t("Conversation history")}
          onKeyDown={event => {
            const target = event.target;
            if (event.key !== "Escape" || event.defaultPrevented || !origin.targetRun || !(target instanceof HTMLElement)) return;
            if (!target.closest('.conversation-turn[data-source-current="true"]') || target.isContentEditable ||
                target.closest('input, textarea, select, [role="combobox"]') || document.querySelector('dialog:modal, .citation-preview')) return;
            event.preventDefault();
            origin.goBack();
          }}>
          <SentImageEditContext.Provider value={imageAvailable && questionThreadId && !composerBlocked && !activeTask && composerMode === "chat" ? {
            workspaceId: workspace.id,
            threadId: questionThreadId,
            attachDisabledReason: selectedModel && !selectedModel.input_modalities.includes("image") ? t("The selected model does not support image input") : undefined,
            onAttach: (resource, blob) => {
              if (resource.workspace_id !== workspace.id || viewScopeRef.current.threadId !== activeThreadId) return false;
              const issue = attachmentController.adoptReady(resource, blob);
              if (issue) { showToast(attachmentIssueMessage(issue, t)); return false; }
              requestAnimationFrame(() => promptRef.current?.focus());
              return true;
            },
          } : null}>
          <PositionedMessageContext.Provider value={destination?.kind === "message" && destination.speaker === "assistant" && destination.quote ? destination.runId : null}>
          <ConversationTimeline documentsByRun={artifactEnabled ? conversationDocuments : undefined} onOpenDocument={openRewriteDocument} onRewriteApplied={refreshCanvas} originRun={origin.targetRun}
            turns={state.stop?.pending ? state.turns.map((turn) => turn.runId === state.stop?.runId ? { ...turn, status: "cancel_requested" as const } : turn) : state.turns}
            workspaceName={workspace.name}
            threadTitle={activeThreadTitle ?? state.thread?.title ?? t("New thread")}
            activeRunId={state.activeRunId}
            running={running}
            busy={approvalBusy}
            workspaceId={workspace.id}
            threadId={questionThreadId}
            canvasApprovals={hasProposal && !taskDestination ? undefined : canvasApprovals}
            canvasQuestions={hasProposal && !taskDestination ? undefined : canvasQuestions}
            onAnswer={onAnswer}
            anchorRef={anchorRef}
            endRef={endRef}
            spacerPx={spacerPx}
            onCopy={copyResponse}
            onDecision={onDecision}
            emptyState={taskSession.task ? <div className="task-conversation-start">
              <div className="user-turn"><div className="user-message"><small>{locale === "zh" ? "任务目标" : "Task goal"}</small><p>{taskSession.task.goal}</p></div></div>
              {inlineTaskStatus}
            </div> : <StudioWelcome showSuggestions={!draft.messages.length} starterPrompts={agent.definition.starter_prompts} disabled={composerBlocked} onSelectPrompt={(value) => { setPrompt(value); promptRef.current?.focus(); }} />}
          />
          </PositionedMessageContext.Provider>
          </SentImageEditContext.Provider>
        </div>

        <div className="composer-wrap">
          {linkedId && !taskDestination && (linkedSession.state.phase === "error" ||
            linkedSession.state.phase === "ready" ||
            (taskSession.task?.id === linkedId && taskSession.state.phase === "ready")) &&
            <p role="status" className="question-location-note">{destination?.kind === "approval"
              ? (locale === "zh" ? "找不到这条任务操作确认记录。" : "This task approval could not be found.")
              : (locale === "zh" ? "找不到这条任务提问记录。" : "This task question could not be found.")}</p>}
          {destination && !linkedId && !taskDestination && dismissedLocation !== destination && (destination.kind === "message" || !taskHydrating) && <StudioLocationLanding key={JSON.stringify([workspace.id, destination])}
            destination={destination} rawText={quoteText} ready={questionThreadId === destination.threadId && state.phase !== "loading" && state.phase !== "error"}
            history={timelineRef} holdPosition={holdPosition} showConversation={showConversation} zh={locale === "zh"} />}
          {canStop && state.stop?.error && <p className="run-stop-error" role="alert">{t(state.stop.error === "Connection lost while stopping. Retry to check the result." ? "Connection lost while stopping. Retry to check the result." : "Stop is not confirmed. Try again.")}</p>}
          {destination?.kind === "message" && destination.returnTo ? <Link className="jump-to-latest visible citation-return"
            href={messageReturnHref(destination.returnTo)} scroll={false}><Undo2 size={14} aria-hidden/>{destination.returnTo.speaker === "user"
              ? (locale === "zh" ? "返回提问" : "Back to question")
              : (locale === "zh" ? "返回引用处" : "Back to citation")}</Link> : origin.targetRun ? <button type="button" className="jump-to-latest visible citation-return" aria-keyshortcuts="Escape" onClick={origin.goBack}>
            <Undo2 size={14} aria-hidden="true"/>{locale === "zh" ? "返回刚才的位置" : "Back to previous position"}
          </button> : <button
            type="button"
            className={clsx("jump-to-latest", showJumpToLatest && "visible")}
            aria-hidden={!showJumpToLatest}
            tabIndex={showJumpToLatest ? 0 : -1}
            disabled={!showJumpToLatest}
            onClick={jumpToLatest}
          ><ArrowDown size={14} aria-hidden="true" />{t("Back to latest")}</button>}
          {state.turns.length > 0 && inlineTaskStatus}
          <div className={clsx("composer", pendingRequest && "awaiting-answer", composerFocused && "focused", running && "running", activeTask && "task-guidance", dragActive && "drag-active")} onDragEnter={handleDragEnter} onDragOver={(event) => { if (!composerBlocked && event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDragLeave={handleDragLeave} onDrop={handleDrop}>
            {imageAvailable && imageScope === conversationKey && !composerBlocked && !activeTask && composerMode === "chat" && <ImageGenerationPanel
              key={imageKey} scopeKey={imageKey}
              onClose={() => { flushSync(() => setImageScope(null)); imageTrigger.current?.focus(); }}
              attachDisabledReason={selectedModel && !selectedModel.input_modalities.includes("image") ? t("The selected model does not support image input") : undefined}
              onAttach={(resource, blob) => {
                if (resource.workspace_id !== workspace.id) return false;
                const issue = attachmentController.adoptReady(resource, blob);
                if (issue) { showToast(attachmentIssueMessage(issue, t)); return false; }
                flushSync(() => setImageScope(null));
                promptRef.current?.focus();
                return true;
              }} />}
            {liveAvailable && liveScope === conversationKey && <LiveVoicePanel
              ensureThread={session.ensureThread}
              onPark={(excerpt, excluded) => voiceReviews.park(conversationKey, excerpt, excluded)}
              onClose={(parked) => {
                setLiveScope(null);
                if (parked) requestAnimationFrame(() => reviewTrigger.current?.focus({ preventScroll: true }));
              }}
              onAddTranscript={text => {
                setPrompt(current => appendComposerInstruction(current, text));
                requestAnimationFrame(() => promptRef.current?.focus({ preventScroll: true }));
              }}
              onAttachSource={excerpt => {
                const error = attachVoiceSource(excerpt);
                if (!error) requestAnimationFrame(() => promptRef.current?.focus({ preventScroll: true }));
                return error;
              }}
            />}
            {reviews.length > 0 && <ParkedVoiceReview key={conversationKey} reviews={reviews} triggerRef={reviewTrigger}
              disabled={composerBlocked || Boolean(activeTask) || composerMode !== "chat"}
              onCorrection={(id, position, correction) => voiceReviews.correct(conversationKey, id, position, correction)}
              onToggleHighlight={(id, position) => voiceReviews.toggleHighlight(conversationKey, id, position)}
              onSelection={(id, excluded) => voiceReviews.select(conversationKey, id, excluded)}
              onDiscard={id => voiceReviews.remove(conversationKey, id)}
              onAdd={(id, text) => {
                setPrompt(current => appendComposerInstruction(current, text));
                voiceReviews.remove(conversationKey, id);
              }}
              onAttach={(id, excerpt) => {
                const error = attachVoiceSource(excerpt);
                if (!error) voiceReviews.remove(conversationKey, id);
                return error;
              }}
            />}
            <ComposerAttachmentTray items={attachmentController.items} onRetry={attachmentController.retry} onRemove={attachmentController.remove} />
            {draft.messages.length > 0 && <DraftExcerpts items={draft.messages} draftKey={draftKey} disabled={composerBlocked} />}
            {draft.citations.length > 0 && <CitationDraft key={draftKey} draftKey={draftKey} threadId={questionThreadId} items={draft.citations} disabled={composerBlocked} />}
            {draft.passagePointer && <ComposerPassage key={JSON.stringify([draftKey, draft.passagePointer])}
              draftKey={draftKey} threadId={questionThreadId} pointer={draft.passagePointer} passage={draft.passage}
              disabled={composerBlocked} onRemove={() => {
                if (draft.passagePointer) composerDrafts.removePassage(draftKey, draft.passagePointer);
                promptRef.current?.focus();
              }} />}
            {draft.memoryOnly && (draft.passagePointer || hasCitations || prompt) && <p className="composer-inline-notice" role="status">{locale === "zh" ? "草稿仅保留在当前页面，刷新后可能丢失。" : "Your draft is kept on this page only and may be lost on reload."}</p>}
            {recovering && draft.rewriteSource && <div className="artifact-reference-actions">
              {recovery.issue?.changed && <button type="button" className="button secondary" onClick={() => openRewriteDocument(draft.rewriteSource!.artifact_id)}>{locale === "zh" ? "打开原文" : "Open document"}</button>}
              {recovery.issue && !recovery.issue.changed && <button type="button" className="button secondary" onClick={recovery.retry}>{locale === "zh" ? "重试" : "Retry"}</button>}
              <button type="button" className="button secondary" onClick={() => { composerDrafts.setDocument(draftKey, null); promptRef.current?.focus(); }}>{locale === "zh" ? "移除待恢复的来源" : "Remove unresolved sources"}</button>
            </div>}
            {selectedReference && <ComposerArtifactReference reference={selectedReference} disabled={composerBlocked} onRemove={() => { composerDrafts.setDocument(draftKey, null); setDocumentReferenceError(null); }} />}
            {selectedReference && documentReferenceError && <p className="composer-inline-notice" role="alert">{referenceCopy(documentReferenceError)}</p>}
            {pendingRequest && <div className="question-entry">
              {pendingApproval ? <ShieldCheck size={15} aria-hidden /> : <MessageCircleQuestion size={15} aria-hidden />}
              <span id="studio-pending-request" role="status">{pendingApproval
                ? (locale === "zh" ? "有操作等你确认" : "An action needs your review") : t("Waiting for your answer")}</span>
              <button type="button" onClick={goToPendingRequest}>{requestAction}<ArrowUpRight size={13} aria-hidden /></button>
            </div>}
            <textarea data-message-draft-key={draftKey} ref={promptRef} rows={pendingRequest ? 1 : 2} aria-describedby={pendingRequest ? "studio-pending-request" : undefined} value={prompt} aria-label={locale === "zh" ? "消息输入" : "Message input"} onChange={(event) => setPrompt(event.target.value)} onFocus={() => setComposerFocused(true)} onBlur={() => setComposerFocused(false)} onPaste={(event) => { const files = Array.from(event.clipboardData.files); if (files.length > 0) { event.preventDefault(); addFiles(files); } }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); if (pendingRequest) goToPendingRequest(); else void submit(); } }} placeholder={pendingRequest ? (locale === "zh" ? "在这里起草下一条消息…" : "Draft your next message here…") : activeTask ? (locale === "zh" ? "引导当前任务…" : "Guide the current Task…") : composerMode === "plan" ? (locale === "zh" ? "描述目标，先生成计划再执行…" : "Describe a goal. Review a plan before it runs…") : hasCitations ? (locale === "zh" ? "想就这些来源问什么？" : "What would you like to ask about these sources?") : draft.passagePointer ? (locale === "zh" ? "想了解这段原文的什么内容？" : "What would you like to know about this passage?") : t("Message {name}…", { name: agent.name })} />
            {attachmentBlockReason && <div className="composer-inline-notice" role="status">{attachmentBlockReason}</div>}
            <div className="composer-footer">
              <div className="composer-tools">
                <button className="composer-tool" aria-label={activeTask ? taskAttachmentMessage : t("Attach files")} disabled={composerBlocked || Boolean(activeTask)} onClick={() => attachmentInputRef.current?.click()}><Paperclip size={15} /></button>
                <input ref={attachmentInputRef} className="visually-hidden" type="file" accept={ATTACHMENT_ACCEPT} multiple onChange={(event) => addFiles(event.target.files)} />
                {!activeTask && <div className="composer-mode-switch" role="group" aria-label={locale === "zh" ? "工作模式" : "Work mode"}><button type="button" className={clsx(composerMode === "chat" && "active")} aria-pressed={composerMode === "chat"} disabled={composerBlocked} onClick={() => setComposerMode("chat")}><MessageSquare size={12} />{locale === "zh" ? "对话" : "Chat"}</button><button type="button" className={clsx(composerMode === "plan" && "active")} aria-pressed={composerMode === "plan"} disabled={composerBlocked || attachmentController.items.length > 0 || Boolean(selectedReference) || recovering || Boolean(draft.passagePointer) || hasCitations} onClick={() => setComposerMode("plan")}><ListChecks size={12} />{locale === "zh" ? "计划" : "Plan"}</button></div>}
                <button className={clsx("context-chip", running && "live")} aria-label={running ? t("Agent is working") : t("Context · {skills} skills · {rules} rules", { skills: contextSkillCount, rules: contextRuleCount })} onClick={openContextLedger}><span className="context-dot" /><span className="context-chip-label">{running ? t("Agent is working") : t("Context · {skills} skills · {rules} rules", { skills: contextSkillCount, rules: contextRuleCount })}</span><ChevronDown size={11} /></button>
                <span className="composer-control-divider" aria-hidden="true" />
                <MobileComposerSettings
                  model={displayedModelValue} effort={displayedReasoningValue}
                  models={modelControlOptions} efforts={reasoningControlOptions}
                  disabled={composerBlocked || Boolean(activeTask)}
                  contextLabel={t("Context · {skills} skills · {rules} rules", { skills: contextSkillCount, rules: contextRuleCount })}
                  onModel={changeModel}
                  onEffort={(value) => setReasoningEffort((value || null) as ReasoningEffort | null)}
                  onContext={openContextLedger}
                />
                <div className={clsx("run-profile-controls", running && "locked")} aria-label={t("Run profile")} title={providerCatalogError ?? undefined}>
                  <span className="run-profile-indicator" aria-hidden="true" />
                  <RunProfileMenu ariaLabel={t("Model profile")} icon={<Cpu size={12} />} value={displayedModelValue} options={modelControlOptions} disabled={composerBlocked || Boolean(activeTask)} onChange={changeModel} />
                  <RunProfileMenu ariaLabel={t("Thinking effort")} icon={<Brain size={12} />} value={displayedReasoningValue} options={reasoningControlOptions} disabled={composerBlocked || Boolean(activeTask)} onChange={(value) => setReasoningEffort((value || null) as ReasoningEffort | null)} align="right" />
                </div>
              </div>
              <div className="composer-send-group"><span>{canStop ? t(stopping ? "Stopping…" : state.stop?.error ? "Retry stop" : "Stop generation") : "↵"}</span>
                {imageAvailable && !activeTask && composerMode === "chat" && !canStop && <button type="button" ref={imageTrigger} className="composer-tool image-generation-launch"
                  aria-label={imageLabel} title={imageTitle} data-image-phase={imagePhase}
                  aria-haspopup="dialog" aria-expanded={imageScope === conversationKey} disabled={composerBlocked}
                  onClick={() => setImageScope(conversationKey)}><ImagePlus size={18} aria-hidden="true" /></button>}
                {liveAvailable && !activeTask && composerMode === "chat" && !canStop && <button type="button" className="live-voice-launch"
                  aria-label={locale === "zh" ? "实时语音对话" : "Live voice"} title={locale === "zh" ? "实时语音对话" : "Live voice"}
                  aria-haspopup="dialog" aria-expanded={liveScope === conversationKey} disabled={composerBlocked}
                  onClick={() => setLiveScope(conversationKey)}><AudioLines size={18} aria-hidden="true" /></button>}
                {canStop ? <button type="button" className="send-button stop-button" aria-label={t(stopping ? "Stopping…" : state.stop?.error ? "Retry stop" : "Stop generation")} aria-busy={stopping} disabled={stopping} onClick={() => void session.stop()}>{stopping ? <span className="send-spinner" /> : <Square size={13} fill="currentColor" />}</button> : <button className="send-button" aria-label={attachmentBlockReason ?? sendButtonLabel} disabled={activeTask ? !prompt.trim() || composerBlocked || !taskCanAcceptGuidance || Boolean(attachmentBlockReason) : ((!prompt.trim() && (hasCitations || Boolean(draft.passagePointer) || attachmentController.items.length === 0)) || composerBlocked || Boolean(attachmentBlockReason))} onClick={() => void submit()}>{planning || confirmingPlan || (activeTask && taskSession.busy) || (!activeTask && running) ? <span className="send-spinner" /> : composerMode === "plan" ? <ListChecks size={17} /> : <ArrowUp size={17} />}</button>}</div>
            </div>
            {dragActive && <div className="composer-drop-overlay"><Paperclip size={18} /><span>{t("Drop files to attach")}</span></div>}
          </div>
          <p className="composer-hint">{pendingApproval ? (locale === "zh" ? "Enter 查看待确认操作" : "Enter to review the action") : pendingQuestion ? (locale === "zh" ? "Enter 前往回答" : "Enter to go to the question") : composerMode === "plan" && !activeTask ? (locale === "zh" ? "生成计划不会执行操作；确认后才开始。" : "Planning takes no action. You decide when to start.") : (locale === "zh" ? "Enter 发送 · Shift + Enter 换行" : "Enter to send · Shift + Enter for a new line")}</p>
        </div>
      </section>

      <aside id="studio-canvas-panel" role="tabpanel" aria-labelledby="mobile-canvas-tab" aria-hidden={!canvasOpen} inert={!canvasOpen ? true : undefined} className={clsx("context-canvas", mobileSurface !== "canvas" && "mobile-surface-hidden")}>
        <header className="canvas-header">
          <div className="canvas-tabs" role="tablist" aria-label={t("Canvas")}>
            <button id="canvas-tab-artifact" role="tab" aria-controls="canvas-panel-artifact" aria-selected={canvasTab === "artifact"} className={clsx(canvasTab === "artifact" && "active")} onClick={() => selectCanvasTab("artifact")}>{t("Artifact")}</button>
            {(taskSession.task || hasProposal) && <button id="canvas-tab-task" role="tab" aria-controls="canvas-panel-task" aria-selected={canvasTab === "task"} className={clsx(canvasTab === "task" && "active")} onClick={() => selectCanvasTab("task")}>{locale === "zh" ? "任务" : "Task"} {!hasProposal && <span>{canvasSession.state.projection.progress.completed}/{canvasSession.state.projection.progress.total}</span>}</button>}
            <button id="canvas-tab-trace" role="tab" aria-controls="canvas-panel-trace" aria-selected={canvasTab === "trace"} className={clsx(canvasTab === "trace" && "active")} onClick={() => selectCanvasTab("trace")}>{t("Trace")} <span>{activeEvents.length}</span></button>
            <button id="canvas-tab-extensions" role="tab" aria-controls="canvas-panel-extensions" aria-selected={canvasTab === "extensions"} className={clsx(canvasTab === "extensions" && "active")} onClick={() => selectCanvasTab("extensions")}>{t("Blocks")} <span>{extensionBlocks.length}</span></button>
            <button id="canvas-tab-context" role="tab" aria-controls="canvas-panel-context" aria-selected={canvasTab === "context"} className={clsx(canvasTab === "context" && "active")} onClick={() => selectCanvasTab("context")}>{t("Context")}</button>
          </div>
          <div className="canvas-actions"><button className="icon-button quiet canvas-close" title={t("Close canvas")} aria-label={t("Close canvas")} onClick={closeCanvas}><PanelRightClose size={14} /></button></div>
        </header>
        <div className="canvas-content">
          <div ref={artifactPanelRef} tabIndex={-1} id="canvas-panel-artifact" role="tabpanel" aria-labelledby="canvas-tab-artifact" aria-hidden={canvasTab !== "artifact"} className={clsx("canvas-panel", canvasTab === "artifact" && "active")}>
            <ArtifactCanvas onResourcesChange={setCanvasResources} workspaceId={workspace.id} citationReturnRef={citationReturnRef} onRewriteLookup={setLocatingRewrite} key={state.thread?.id ?? activeThreadId ?? "new-thread"} enabled={artifactEnabled || taskReader.hasOrigin} readingTaskDocument={backToTask} threadId={state.thread?.id ?? activeThreadId} refreshKey={JSON.stringify([taskArtifactRefreshKey(taskSession.task, state.thread?.id ?? activeThreadId), referenceRefresh])} eventArtifacts={eventArtifacts} citationEvents={artifactCitationEvents} activeRunId={state.activeRunId} running={running && artifactBelongsToLatestTurn && artifactEvent?.payload.streaming !== false} onNotify={showToast} onUseInConversation={useDocumentInConversation} canUseInConversation={!composerBlocked && !activeTask && composerMode === "chat" && state.thread?.id === activeThreadId} />
          </div>
          {(taskSession.task || hasProposal) && <div id="canvas-panel-task" role="tabpanel" aria-labelledby="canvas-tab-task" aria-hidden={canvasTab !== "task"} className={clsx("canvas-panel", "task-canvas-panel", canvasTab === "task" && "active")}>
            {hasProposal && !taskDestination ? <TaskProposalPanel proposal={proposal} confirming={confirmingPlan} onConfirm={() => void confirmPlan()} /> : <TaskCanvas
              session={canvasSession.state}
              landing={taskLanding}
              onOpenArtifact={taskReader.open}
              openingArtifactId={taskReader.openingId}
              approvalBusy={canvasSession.decidingApproval}
              onDecision={canvasSession.decideApproval}
              onAnswer={canvasSession.answerClarification}
              onSelectStep={canvasSession.selectStep}
              onBeginPlanEdit={canvasSession.beginPlanEdit}
              onPlanDraftChange={canvasSession.changePlanDraft}
              onSavePlan={() => { void canvasSession.savePlan().catch((error) => showToast(error instanceof Error ? error.message : (locale === "zh" ? "保存任务计划失败" : "Unable to save Task plan"))); }}
              onCancelPlanEdit={canvasSession.cancelPlanEdit}
              onCommand={(command, stepId) => { void canvasSession.sendCommand(command, stepId).catch(error => showToast(error instanceof Error ? error.message : (locale === "zh" ? "任务操作失败" : "Task action failed"))); }}
              onDismissError={canvasSession.clearError}
            />}
          </div>}
          <div id="canvas-panel-trace" role="tabpanel" aria-labelledby="canvas-tab-trace" aria-hidden={canvasTab !== "trace"} className={clsx("canvas-panel", canvasTab === "trace" && "active")}>
            <TraceTimeline events={activeEvents} />
          </div>
          <div id="canvas-panel-extensions" role="tabpanel" aria-labelledby="canvas-tab-extensions" aria-hidden={canvasTab !== "extensions"} className={clsx("canvas-panel", canvasTab === "extensions" && "active")}>
            <ExtensionUIBlocks blocks={extensionBlocks} events={activeEvents} context={hostContext} busy={blocked} onSubmit={submitExtensionAction} />
          </div>
          <div id="canvas-panel-context" role="tabpanel" aria-labelledby="canvas-tab-context" aria-hidden={canvasTab !== "context"} className={clsx("canvas-panel", canvasTab === "context" && "active")}>
            <ContextLedger agent={agent} threadId={state.thread?.id ?? null} skills={skills} rules={rules} catalogError={customizationError} assembly={session.contextAssembly} />
          </div>
        </div>
        <footer className="canvas-footer" data-review-return={canReturnToComparison || backToTask || undefined}>
          {canReturnToComparison
            ? <button type="button" className="canvas-return-comparison" onClick={returnToComparison}><Undo2 size={15} aria-hidden />{locale === "zh" ? "返回修改对照" : "Back to comparison"}</button>
            : backToTask ? <button type="button" className="canvas-return-comparison" onClick={taskReader.back}><Undo2 size={15} aria-hidden />{locale === "zh" ? "返回任务" : "Back to task"}</button>
            : <span><Clock3 size={12} />{t("Updated just now")}</span>}
          {canReturnToComparison && locatingRewrite
            ? <span role="status" className="canvas-locating-passage">{locale === "zh" ? "正在定位改写处…" : "Finding the passage…"}</span>
            : <span>{canvasTab === "extensions" ? t("Declarative UI · {count} blocks", { count: extensionBlocks.length }) : canvasTab === "task" ? (locale === "zh" ? "可恢复任务" : "Durable Task") : t(canvasTab === "artifact" ? "Artifact" : canvasTab === "trace" ? "Trace" : "Context")}</span>}
        </footer>
      </aside>
      {toast && <Toast message={toast} />}
    </div>
    </PassageFollowupContext.Provider></CitationFollowupContext.Provider></CitationNavigationContext.Provider></CitationThreadContext.Provider>
  );
}

function attachmentIssueMessage(issue: AttachmentValidationIssue, t: ReturnType<typeof useI18n>["t"]): string {
  if (issue === "unsupported_type") return t("Use PNG, JPEG, WebP, TXT, MD, PDF, or DOCX files");
  if (issue === "too_large") return t("Images may be up to 5 MiB and documents up to 8 MiB");
  if (issue === "too_many") return t("Attach up to 4 files per message");
  return t("Attachments may total up to 20 MiB per message");
}

function modelProfileLabel(profile: ProviderModelProfile, t: ReturnType<typeof useI18n>["t"]): string {
  const tierKey = tierLabelKey(profile.tier);
  return tierKey ? t(tierKey) : profile.label;
}

function reasoningLabelKey(effort: ReasoningEffort): "Off" | "Low" | "Medium" | "High" {
  if (effort === "none") return "Off";
  if (effort === "low") return "Low";
  if (effort === "medium") return "Medium";
  return "High";
}

function RunProfileMenu({
  ariaLabel,
  icon,
  value,
  options,
  disabled,
  align = "left",
  onChange,
}: {
  ariaLabel: string;
  icon: ReactNode;
  value: string;
  options: Array<{ value: string; label: string; shortLabel?: string; disabled?: boolean }>;
  disabled: boolean;
  align?: "left" | "right";
  onChange: (value: string) => void;
}) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value) ?? options[0];

  useEffect(() => {
    if (disabled) detailsRef.current?.removeAttribute("open");
  }, [disabled]);

  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const node = detailsRef.current;
      if (node?.open && event.target instanceof Node && !node.contains(event.target)) node.removeAttribute("open");
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !detailsRef.current?.open) return;
      detailsRef.current.removeAttribute("open");
      detailsRef.current.querySelector("summary")?.focus();
    };
    window.addEventListener("pointerdown", closeOutside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeOutside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  return (
    <details ref={detailsRef} className={clsx("run-profile-menu", align === "right" && "align-right", disabled && "disabled")} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary role="button" aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} aria-disabled={disabled} title={selected?.label ?? ariaLabel} onClick={(event) => { if (disabled) event.preventDefault(); }}>
        {icon}<span key={value || "agent-default"}>{selected?.shortLabel ?? selected?.label ?? ariaLabel}</span><ChevronDown size={10} aria-hidden="true" />
      </summary>
      <div className="run-profile-popover" role="listbox" aria-label={ariaLabel}>
        <div className="run-profile-popover-label">{ariaLabel}</div>
        {options.map((option) => (
          <button
            type="button"
            role="option"
            aria-selected={option.value === value}
            disabled={option.disabled}
            key={option.value || "agent-default"}
            onClick={() => {
              onChange(option.value);
              detailsRef.current?.removeAttribute("open");
              detailsRef.current?.querySelector("summary")?.focus();
            }}
          >
            <span>{option.label}</span>{option.value === value && <Check size={12} />}
          </button>
        ))}
      </div>
    </details>
  );
}

function TraceTimeline({ events }: { events: ExecutionEvent[] }) {
  const { t } = useI18n();
  return <div className="trace-timeline">{summarizeTraceEvents(events).map((event) => (
    <div className="trace-item" key={event.id}><span className={clsx("trace-node", event.type === "run.completed" && "done")} /><div><strong>{event.type}</strong><p>{event.payload.summary ?? event.payload.result_summary ?? event.payload.label ?? event.payload.status ?? t("Event recorded")}</p><small>#{event.sequence} · {new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</small></div></div>
  ))}</div>;
}

function summarizeTraceEvents(events: ExecutionEvent[]): ExecutionEvent[] {
  const visible: ExecutionEvent[] = [];
  for (const event of events) {
    if ((event.type === "message.delta" || event.type === "reasoning.delta") && visible.at(-1)?.type === event.type) continue;
    visible.push(event);
  }
  return visible;
}

function ContextLedger({
  agent,
  threadId,
  skills,
  rules,
  catalogError,
  assembly,
}: {
  agent: Agent;
  threadId: string | null;
  skills: Skill[];
  rules: Rule[];
  catalogError: string | null;
  assembly: ContextAssembly | null;
}) {
  const { t } = useI18n();
  const [view, setView] = useState<"next" | "last">("next");
  const [configuration, setConfiguration] = useState<ThreadConfiguration | null>(null);
  const [activeSkills, setActiveSkills] = useState<string[]>([]);
  const [manualRules, setManualRules] = useState<string[]>([]);
  const [state, setState] = useState<"loading" | "saved" | "unsaved" | "saving" | "error">("loading");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!threadId) {
      setConfiguration(null); setActiveSkills([]); setManualRules([]); setState("saved"); setError(null);
      return () => { active = false; };
    }
    setState("loading"); setError(null);
    void alcuinApi.getThreadConfiguration(threadId).then((next) => {
      if (!active) return;
      setConfiguration(next);
      setActiveSkills(next.active_skill_version_ids);
      setManualRules(next.manual_rule_version_ids);
      setState("saved");
    }).catch((reason) => {
      if (!active) return;
      setState("error");
      setError(reason instanceof Error ? reason.message : t("Unable to load next-turn context"));
    });
    return () => { active = false; };
  }, [threadId, t]);

  const boundSkills = skills.filter((skill) => skill.enabled && (agent.definition.skills ?? []).some((binding) => binding.skill_version_id === skill.current_version_id));
  const alwaysSkills = new Set((agent.definition.skills ?? []).filter((binding) => binding.mode === "always").map((binding) => binding.skill_version_id));
  const selectableSkills = new Set(boundSkills.filter((skill) => isSkillManuallySelectable(skill, alwaysSkills)).map((skill) => skill.current_version_id));
  const boundRuleVersionIds = new Set((agent.definition.rules ?? []).map((binding) => binding.rule_version_id));
  const boundManualRules = rules.filter((rule) => isManualRuleAvailable(rule, boundRuleVersionIds, threadId));
  const automaticRules = rules.filter((rule) => rule.enabled && rule.definition.activation !== "manual" && (rule.scope === "workspace" || (agent.definition.rules ?? []).some((binding) => binding.rule_version_id === rule.current_version_id) || (rule.scope === "thread" && rule.thread_id === threadId)));
  const setSkill = (id: string) => { if (!selectableSkills.has(id)) return; setActiveSkills((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]); setState("unsaved"); };
  const setRule = (id: string) => { setManualRules((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]); setState("unsaved"); };
  async function saveNextTurn() {
    if (!threadId || !configuration || state === "saving") return;
    setState("saving"); setError(null);
    try {
      const next = await alcuinApi.updateThreadConfiguration(threadId, { expected_revision: configuration.revision, active_skill_version_ids: activeSkills.filter((id) => selectableSkills.has(id)), manual_rule_version_ids: manualRules });
      setConfiguration(next);
      setActiveSkills(next.active_skill_version_ids);
      setManualRules(next.manual_rule_version_ids);
      setState("saved");
    } catch (reason) {
      setState("error");
      setError(reason instanceof Error ? reason.message : t("Unable to save next-turn context"));
    }
  }

  return <div className="context-inspector context-ledger">
    <div className="ledger-switch"><button className={clsx(view === "next" && "active")} onClick={() => setView("next")}>{t("Next turn")}</button><button className={clsx(view === "last" && "active")} onClick={() => setView("last")}>{t("Last run")}</button></div>
    {view === "next" ? <>
      <div className="context-ledger-note"><strong>{t("Changes apply from the next message until you change them")}</strong><p>{t("Selections stay with this thread until you change them. They never rewrite the Agent definition or past runs.")}</p></div>
      {!threadId ? <div className="context-empty"><Sparkles size={18} /><strong>{t("Start this thread first")}</strong><span>{t("Send the first message, then choose sticky Skills and Manual Rules for following turns.")}</span></div> : state === "loading" ? <div className="panel-loading"><span className="micro-loader" />{t("Loading context…")}</div> : <>
        {catalogError && <div className="wizard-error">{catalogError}</div>}
        <div className="ledger-section"><div className="ledger-heading"><div><label>{t("Skills")}</label><span>{t("Load extra operating knowledge now")}</span></div><small>{activeSkills.filter((id) => selectableSkills.has(id)).length + alwaysSkills.size}</small></div><div className="ledger-options">{boundSkills.map((skill) => { const forced = alwaysSkills.has(skill.current_version_id); const selectable = isSkillManuallySelectable(skill, alwaysSkills); const selected = forced || (selectable && activeSkills.includes(skill.current_version_id)); return <button className={clsx("ledger-option", selected && "selected")} key={skill.id} onClick={() => setSkill(skill.current_version_id)} disabled={!selectable}><span className="ledger-check">{selected && <Check size={11} />}</span><div><strong>{skillDisplayName(skill)}</strong><small>{forced ? t("Always loaded by Agent") : !skill.definition.user_invocable ? t("Model only; not manually selectable") : skill.definition.description}</small></div></button>; })}{!boundSkills.length && <div className="ledger-empty">{t("No enabled Skills are bound to this Agent.")}</div>}</div></div>
        <div className="ledger-section"><div className="ledger-heading"><div><label>{t("Manual Rules")}</label><span>{t("Explicit boundaries for the next turn")}</span></div><small>{manualRules.length}</small></div><div className="ledger-options">{boundManualRules.map((rule) => { const selected = manualRules.includes(rule.current_version_id); return <button className={clsx("ledger-option", selected && "selected")} key={rule.id} onClick={() => setRule(rule.current_version_id)}><span className="ledger-check">{selected && <Check size={11} />}</span><div><strong>{rule.definition.name}</strong><small>{rule.definition.description || rule.definition.content.slice(0, 90)}</small></div></button>; })}{!boundManualRules.length && <div className="ledger-empty">{t("No Manual Rules are available for this thread.")}</div>}</div></div>
        {automaticRules.length > 0 && <div className="ledger-section passive"><div className="ledger-heading"><div><label>{t("Automatic Rules")}</label><span>{t("Shown for awareness; activation is deterministic")}</span></div><small>{automaticRules.length}</small></div>{automaticRules.map((rule) => <div className="automatic-rule" key={rule.id}><span className={`activation-badge ${rule.definition.activation}`}>{t(rule.definition.activation === "always" ? "Always" : "Conditional")}</span><strong>{rule.definition.name}</strong></div>)}</div>}
        {error && <div className="wizard-error">{error}</div>}
        <div className="ledger-save"><span className={`save-indicator ${state}`}>{t(state === "saved" ? "Saved" : state === "unsaved" ? "Unsaved changes" : state === "saving" ? "Saving…" : "Save failed")}</span><button className="button dark" disabled={state === "saved" || state === "saving"} onClick={() => void saveNextTurn()}><Save size={13} />{t("Save for next turn")}</button></div>
      </>}
    </> : assembly ? <>
      <div className="context-ledger-note immutable"><strong>{t("Immutable safe trace")}</strong><p>{t("This is what the last run received, without message bodies, secrets, or raw Rule and Skill content.")}</p></div>
      <div className="context-metrics"><div><span>{t("Estimated input")}</span><strong>{assembly.estimated_input_tokens.toLocaleString()}</strong><small>tokens</small></div><div><span>{t("Effective budget")}</span><strong>{assembly.effective_budget_tokens.toLocaleString()}</strong><small>tokens</small></div></div>
      <div className="context-group"><label>{t("Assembled context")}</label><div className="context-entry-list">{assembly.entries.map((entry, index) => <div className={clsx("context-entry", !entry.included && "excluded")} key={`${entry.kind}-${entry.label}-${index}`}><span>{entry.kind}</span><strong>{entry.label}</strong><small>{entry.token_estimate == null ? t("Token estimate unavailable") : t("{count} tokens", { count: entry.token_estimate })}</small><span className={clsx("context-entry-status", entry.digest && "verified")}>{entry.digest && <Check size={10} />}{t(entry.digest ? "Verified source" : entry.included ? "Included" : "Not included")}</span></div>)}</div></div>
      <div className="context-group context-provenance"><label>{t("Context provenance")}</label><span>{t("Messages through #{sequence}", { sequence: assembly.message_sequence_through })}</span><span>{assembly.active_compaction_id ? t("Compacted conversation history") : t("Full conversation history")}</span></div>
    </> : <div className="context-empty"><Sparkles size={18} /><strong>{t("Context snapshot unavailable")}</strong><span>{t("Run this thread to inspect the operator-safe assembled context.")}</span></div>}
  </div>;
}
