"use client";

import type { StudioAssistant, AttachmentPassageMessagePart, AttachmentPassagePointer, ArtifactReferenceMessagePart, ArtifactResource, ArtifactSelection, CitationReferenceMessagePart, CitationReferencePointer, ContextAssembly, Extension, MessageReferencePart, Rule, Skill, Thread, ThreadConfiguration } from "@alcuin/contracts";
import { AlcuinApiError, type ProviderStatus, type ReasoningEffort } from "@alcuin/sdk";
import {
  ArrowUp,
  AudioLines,
  ScanEye,
  ArrowDown,
  Undo2,
  Check,
  PanelRightClose,
  PanelRightOpen,
  Paperclip,
  TextSearch,
  ListChecks,
  History,
  Blocks,
  FileText,
  Layers,
  X,
  MessageCircleQuestion,
  ShieldCheck,
  ArrowUpRight,
  Save,
  Sparkles,
  Square,
} from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import type { CanvasCitationHandle, CanvasCitationPosition, CanvasRewriteTarget } from "./citations/canvas-citation-position";
import { clsx } from "clsx";

import { alcuinApi } from "@/shared/lib/api";
import Link from "next/link";
import { messageReturnHref, restoreChatPosition, type ReadingPosition } from "./message-search-location";
import { useConversationReadingPlace } from "./use-conversation-reading-place";
import { LatestReplyUpdate } from "./latest-reply-update";
import { PositionedMessageContext, StudioLocationLanding, type StudioLocation } from "./studio-location";
import { approvalRecords } from "./approvals/approval-model";
import { questionRecords } from "./questions/question-model";
import "./questions/question-entry.css";
import "./studio-composer.css";
import { SentImageEditContext } from "./attachments/sent-image-edit-context";
import { ReplyActivityContext } from "./activity/reply-activity-context";
import { ConversationActivity } from "./conversation-activity";
import { ConversationTimeline } from "@/features/studio/conversation-timeline";
import { ConnectionNotice } from "./connection-notice";
import { ConversationStarters, StudioWelcome } from "@/features/studio/studio-welcome";
import entryStyles from "./studio-entry.module.css";
import { useTaskProposal } from "@/features/studio/tasks/use-task-proposal";
import { TaskProposalPanel } from "@/features/studio/tasks/task-proposal-panel";
import { PlanDraftReturn } from "./tasks/plan-draft-return";
import { ProposalComposer, ProposalSummary } from "@/features/studio/tasks/proposal-conversation";
import { ATTACHMENT_ACCEPT, ComposerAttachmentTray, useComposerAttachments, type AttachmentValidationIssue } from "@/features/studio/attachments";
import { pairedAnswerId, pairedRevisionId } from "./message-source-selection";
import { DraftExcerpts } from "./message-excerpts";
import { TaskQuoteContext } from "./tasks/task-quote-context";
import { TaskQuoteReader, useTaskQuoteReader } from "./tasks/task-quote-reader";
import { CitationThreadContext } from "./citations/citation-document";
import { ArtifactCanvas, isArtifactResource } from "@/features/studio/artifacts";
import { conversationDocumentsByRun, taskArtifactRefreshKey } from "@/features/studio/artifacts/artifact-workspace-model";
import { ExtensionUIBlocks } from "@/features/studio/extension-ui-blocks";
import { Toast } from "@/shared/components/ui";
import { skillDisplayName } from "@/shared/lib/customization";
import { isManualRuleAvailable, isSkillManuallySelectable } from "@/features/studio/context-ledger-model";
import { ReplyModelsContext } from "./use-reply-model-receipt";
import { useConversationModel } from "./use-conversation-model";
import { type ComposerModel, isComposerPreferenceUnavailable, modelChoiceId, modelsForAgent, runProfileFromEvents } from "@/features/studio/run-profile-model";
import { usePinnedTurnScroll } from "@/features/studio/use-pinned-turn-scroll";
import { useThreadSession } from "@/features/studio/use-thread-session";
import { findTaskInteraction, matchesTaskLink, requestsByRun, taskLinkLanding, taskPlanLanding } from "./tasks/task-interaction-location";
import { useTaskDocumentNavigation } from "./tasks/use-task-document-navigation";
import { guidanceDestinations } from "./tasks/task-projection";
import { GuidanceAddress, GuidancePicker, guidanceFailure } from "./tasks/guidance-picker";
import { TaskCanvas, type TaskCanvasLanding, TaskInlineStatus, interventionCommandForStatus, useTaskSession } from "@/features/studio/tasks";
import { resolveExtensionUIBlocks, type ResolvedExtensionUIBlock } from "@/features/extensions";
import { useI18n } from "@/shared/lib/i18n";
import { MediaComposerMenu } from "./media/media-composer-menu";
import { LiveVoicePanel } from "./media/live-voice-panel";
import { ParkedVoiceReview } from "./media/parked-voice-review";
import { voiceExcerptFile, type VoiceExcerpt } from "./media/voice-excerpt";
import { VoicePanel } from "./media/voice-panel";
import { imageGenerationScope } from "./media/image-generation-store";
import { promoteImageGenerationSession, useImageGenerationPhase } from "./media/image-generation-session";
import { ImageGenerationPanel } from "./media/image-generation-panel";
import { providerName } from "@/features/agents/provider-picker";
import { MessageComposerInput } from "./message-composer-input";
import { ComposerSettings, type ComposerSettingsHandle } from "@/features/studio/composer-settings";
import { ComposerArtifactReference } from "@/features/studio/artifacts/artifact-reference";
import { appendComposerInstruction } from "./composer-instruction";
import { ComposerAttachmentActions } from "./attachments/composer-attachment-actions";
import { canStagePassage, composerDraftKey, composerDrafts, type DraftSelection, EMPTY_COMPOSER_DRAFT, sameCitation, samePassage } from "./composer-draft-store";
import { CitationDraft } from "./citations/citation-draft";
import { ReplyQuoteContext, useReplyQuoteActions } from "./reply-quote-context";
import { branchReadingPlace, returnToBranch } from "./branch-navigation";
import { BranchHistory } from "./branch-history";
import { BranchNavigationContext } from "./reply-branch-action";
import { ReplySelectionShortcut } from "./reply-selection-shortcut";
import { CitationNavigationContext, useCitationNavigation } from "./citations/citation-navigation";
import { AnswerHistoryContext } from "./questions/answer-history-context";
import { createAnswerHistorySelector } from "./questions/answer-history";
import { CitationFollowupContext } from "./citations/citation-followup";
import { savedAnswer } from "./citations/citation-model";
import { draftReference, useSourceRecovery } from "./use-source-recovery";
import { PassageFollowupContext, PassageFollowupConflictError } from "./attachments/passage-followup";
import { FollowupInterrupt } from "./followup-interrupt";
import { useAfterReply } from "./use-after-reply";
import { ComposerPassage } from "./attachments/composer-passage";
import { ComposerWebSource } from "./composer-web-source";
import { QuestionRevisionDraft } from "./question-revision-draft";
import { ReplyCorrections, type SendReplyCorrection } from "./reply-correction";
import { createHistorySelector } from "./reply-correction-history";
import { CorrectionHistoryContext } from "./correction-history";
import { SendAnswerUpdate } from "./questions/answer-update";
import { QuestionRevisionSources } from "./question-revision-sources";
import { ComposerContextNotice } from "./composer-context-notice";
import { artifactReferenceCopy, artifactReferenceError } from "@/features/studio/artifacts/artifact-reference-copy";

function webQueryRejection(error: AlcuinApiError) {
  switch (error.detail) {
    case "Public web search is unavailable":
      return "Web search is unavailable. Your draft is saved. Retry or remove the web query.";
    case "Provide a public search query without credentials":
      return "Your draft is saved. Remove credentials from the web query before sending.";
    case "Public search requires printable query text":
      return "Your draft is saved. Remove hidden characters from the web query before sending.";
    default:
      return null;
  }
}

type CanvasTab = "artifact" | "task" | "trace" | "extensions" | "context";
type MobileSurface = "conversation" | "canvas";

export function StudioView({
  webSearchAvailable,
  workspace,
  agent,
  explicitAssistant,
  extensions,
  skills,
  rules,
  providers = [],
  providerCatalogError = null,
  onReloadModels,
  customizationError,
  activeThreadId,
  destination,
  activeThreadTitle,
  resumeChat,
  onFindInChat,
  onBackToResults,
  searchPosition,
  onSearchPositionRestored,
  onMessageDraftChange,
  resumeDraft,
  onThreadActivity,
  onTaskStatusChange,
  onShowCurrentTask,
  onThreadCreated,
  onBranchCreated,
  onRunCreated,
  onPendingRequestsChange,
}: {
  webSearchAvailable: boolean;
  workspace: { id: string; name: string };
  agent?: StudioAssistant;
  explicitAssistant: boolean;
  extensions: Extension[];
  skills: Skill[];
  rules: Rule[];
  providers?: ProviderStatus[];
  providerCatalogError?: string | null;
  onReloadModels?: () => void;
  customizationError: string | null;
  activeThreadId: string | null;
  destination?: StudioLocation | null;
  activeThreadTitle?: string;
  resumeChat?: { id: string; title: string };
  onPendingRequestsChange?: () => void;
  onFindInChat: (scope: "thread" | "saved", pickSaved?: boolean) => void;
  onBackToResults?: () => void;
  searchPosition?: ReadingPosition;
  onSearchPositionRestored: () => void;
  onMessageDraftChange?: (key: string | null) => void;
  resumeDraft?: { key: string; selection?: DraftSelection; done(): void };
  onThreadActivity?: (threadId: string) => void;
  onTaskStatusChange: (status?: string) => void;
  onShowCurrentTask: (id: string) => void;
  onThreadCreated: (thread: Thread) => void;
  onBranchCreated: (thread: Thread) => void;
  onRunCreated: (runId: string) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const referenceCopy = artifactReferenceCopy(locale);
  const draftKey = composerDraftKey(workspace.id, agent?.id ?? "", activeThreadId);
  const readDraft = useCallback(() => composerDrafts.read(draftKey), [draftKey]);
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
  const draft = useSyncExternalStore(composerDrafts.subscribe, readDraft, () => EMPTY_COMPOSER_DRAFT);
  const { text: prompt, mode: composerMode, reference: selectedReference, modelSelection, reasoningEffort } = draft;
  const setPrompt = (value: string | ((text: string) => string)) => composerDrafts.writeText(draftKey, value);
  const setComposerMode = (mode: "chat" | "plan") => composerDrafts.setMode(draftKey, mode);
  const setDocumentReference = (reference: ArtifactReferenceMessagePart | null) => composerDrafts.setReference(draftKey, reference);
  const [documentReferenceError, setDocumentReferenceError] = useState<string | null>(null);
  const [locatingRewrite, setLocatingRewrite] = useState(false);
  const [reviewOrigin, setReviewOrigin] = useState<{ scope: string; runId: string } | null>(null);
  const [referenceRefresh, setReferenceRefresh] = useState(0);
  const refreshCanvas = useCallback(() => setReferenceRefresh(value => value + 1), []);
  const [canvasResources, setCanvasResources] = useState<ArtifactResource[]>([]);
  const [canvasTab, setCanvasTab] = useState<CanvasTab>("artifact");
  const [canvasOpen, setCanvasOpen] = useState(false);
  const [activityRun, setActivityRun] = useState<string | null>(null);
  const [mobileSurface, setMobileSurface] = useState<MobileSurface>("conversation");
  const showConversation = useCallback(() => setMobileSurface("conversation"), []);
  const imageAvailable = providers.some(provider => provider.image_generation === true);
  const mediaAvailable = providers.some((provider) => provider.configured && providerName(provider) === "OpenAI");
  const liveVoiceAvailable = providers.some((provider) => provider.realtime_voice === true);
  const mediaTrigger = useRef<HTMLButtonElement>(null);
  const voiceReviewEntry = useRef<HTMLButtonElement>(null);
  const [mediaPanel, setMediaPanel] = useState<{ type: "voice" | "image" | "live"; origin: { key: string } } | null>(null);
  const [confirmingPlan, setConfirmingPlan] = useState(false);
  const confirmationRef = useRef(false);
  const proposalTextRevision = useRef<number | null>(null);
  const viewScopeRef = useRef({ key: draftKey });
  const interruptRequest = useRef<{ runId: string; scope: { key: string } } | null>(null);
  const [interrupting, setInterrupting] = useState(false);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const modelListRef = useRef<ComposerSettingsHandle>(null);
  const [toast, setToast] = useState<{ message: string; runId?: string } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const [composerFocused, setComposerFocused] = useState(false);
  const [unavailableRevision, setUnavailableRevision] = useState<{ key: string; runId: string } | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const approvalsInFlight = useRef(new Set<string>());
  const [busyApprovals, setBusyApprovals] = useState<ReadonlySet<string>>(new Set());
  const approvalBusy = busyApprovals.has(draftKey);
  const userSelectedCanvasRef = useRef(false);
  const liveArtifactRun = useRef<string | null>(null);
  const canvasScope = useRef({ workspaceId: workspace.id, threadId: activeThreadId });
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const attachmentController = useComposerAttachments(draftKey, composerDrafts.setAttachments);
  const promoteAttachments = attachmentController.promoteScope;
  const hostContext = useMemo(() => ({}), []);
  const handleThreadCreated = useCallback((thread: Thread) => {
    const target = composerDraftKey(thread.workspace_id, thread.agent_id, thread.id);
    composerDrafts.promote(draftKey, target);
    promoteImageGenerationSession(imageKey, imageGenerationScope(thread.workspace_id, thread.agent_id, thread.id));
    promoteAttachments(draftKey, target);
    viewScopeRef.current.key = target;
    onThreadCreated(thread);
  }, [draftKey, imageKey, onThreadCreated, promoteAttachments]);
  const session = useThreadSession({
    workspaceId: workspace.id,
    agent,
    threadId: activeThreadId,
    hostContext,
    onThreadCreated: handleThreadCreated,
    onRunCreated,
  });
  const { state } = session;
  const sourceRecovery = useSourceRecovery({
    draftKey, workspaceId: workspace.id, threadId: activeThreadId,
    enabled: Boolean(agent && draft.missingPointers.length && (!activeThreadId ||
      (state.thread?.id === activeThreadId && state.thread.agent_id === agent.id && state.thread.workspace_id === workspace.id))),
    restoreReady: attachmentController.restoreReady,
    runStatus: (id) => {
      const status = state.turns.find((turn) => turn.runId === id)?.status;
      return status === "submitting" ? undefined : status;
    },
  });
  const quotedTurn = destination?.kind === "message" && destination.quote
    ? state.turns.find(turn => turn.runId === destination.runId) : undefined;
  const quoteText = destination?.kind === "message" && destination.speaker === "user" ? quotedTurn?.input : quotedTurn?.assistantText;
  const refreshThread = session.refresh;
  const passageThreadId = activeThreadId && state.thread?.id === activeThreadId &&
    state.thread.workspace_id === workspace.id && state.thread.agent_id === agent?.id ? activeThreadId : null;
  const passageReturnLink = useRef<HTMLAnchorElement>(null);
  const returnTo = useMemo(() => {
    const origin = destination && "returnTo" in destination ? destination.returnTo : undefined;
    if (!origin || !("inputId" in origin)) return origin;
    if (origin.threadId !== passageThreadId) return;
    const turn = state.turns.find(item => item.runId === origin.runId);
    if (turn && questionRecords(turn.events, turn.status).some(record => !record.taskId && record.id === origin.inputId)) {
      return origin;
    }
  }, [destination, passageThreadId, state.turns]);
  const proposal = useTaskProposal({
    workspaceId: workspace.id, agentId: agent?.id, threadId: state.thread?.id ?? activeThreadId,
    verified: Boolean(passageThreadId), ensureThread: session.ensureThread,
  });
  const { recovery } = proposal;
  const hasProposal = proposal.phase !== "idle"
    && proposal.scope?.agentId === agent?.id
    && proposal.scope?.threadId === activeThreadId;
  const planning = proposal.phase === "generating";
  const taskSession = useTaskSession({
    workspaceId: workspace.id,
    threadId: state.thread?.id ?? activeThreadId,
    ensureThread: session.ensureThread,
  });
  const activeTask = taskSession.activeTask;
  const [dismissedLocation, setDismissedLocation] = useState<StudioLocation | null>(null);
  const linkedId = destination && destination.kind !== "message" && destination.threadId === activeThreadId
    && dismissedLocation !== destination ? destination.taskId : undefined;
  const taskRoute = destination?.kind === "task" && linkedId !== undefined ? destination : null;
  const currentMatches = matchesTaskLink(taskSession.task, workspace.id, activeThreadId, linkedId);
  const unavailable = taskSession.state.error === "task-unavailable";
  const currentLoaded = !unavailable && taskSession.state.phase !== "idle" && taskSession.state.phase !== "loading";
  const linkedSession = useTaskSession({
    threadId: linkedId && currentLoaded && !currentMatches ? activeThreadId : null,
    targetTaskId: linkedId,
    workspaceId: workspace.id,
    ensureThread: session.ensureThread,
  });
  const linkedTask = !currentMatches && matchesTaskLink(linkedSession.task, workspace.id, activeThreadId, linkedId)
    && Boolean(taskRoute || findTaskInteraction(linkedSession.task, destination));
  const canvasSession = linkedTask ? linkedSession : taskSession;
  const routeTask = taskRoute && (currentMatches || linkedTask) ? canvasSession.task : null;
  const locatingTask = taskRoute && !routeTask;
  const missingTask = locatingTask && (unavailable || !linkedId || linkedSession.state.phase === "error" || linkedSession.state.phase === "ready");
  const taskQuestions = canvasSession.task?.clarifications;
  const taskApprovals = canvasSession.task?.approvals;
  const canvasQuestions = useMemo(() => requestsByRun(taskQuestions), [taskQuestions]);
  const canvasApprovals = useMemo(() => requestsByRun(taskApprovals), [taskApprovals]);
  const interaction = destination !== dismissedLocation && canvasSession.task?.workspace_id === workspace.id
    ? findTaskInteraction(canvasSession.task, destination) : undefined;
  const taskDestination = taskRoute ?? interaction;
  const [taskLanding, setTaskLanding] = useState<TaskCanvasLanding | null>(null);
  const selectTaskStep = canvasSession.selectStep;
  const targetRequestId = interaction?.id;
  const targetStepId = interaction?.step_id;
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
  const currentTaskStatus = taskSession.task?.status;
  useEffect(() => {
    onTaskStatusChange(taskId ? taskId + "/" + currentTaskStatus : undefined);
  }, [taskId, currentTaskStatus, onTaskStatusChange]);
  useEffect(() => {
    const changedThreadId = taskThreadId ?? threadWithInput;
    if (changedThreadId) onThreadActivity?.(changedThreadId);
  }, [threadWithInput, state.activeRunId, taskId, taskThreadId, onThreadActivity]);
  const taskCanAcceptGuidance = Boolean(activeTask && activeTask.thread_id === passageThreadId
    && activeTask.workspace_id === workspace.id && interventionCommandForStatus(activeTask.status));
  const destinations = activeTask && taskCanAcceptGuidance ? guidanceDestinations(activeTask) : [];
  const recipient = activeTask && draft.guidanceTarget?.taskId === activeTask.id
    ? destinations.find(item => item.step.id === draft.guidanceTarget?.stepId && !item.reserved) : undefined;
  const staleRecipient = Boolean(draft.guidanceTarget && !recipient);
  const running = session.running;
  const blocked = session.blocked;
  const taskHydrating = taskSession.state.phase === "loading";
  const hasUnresolvedRewrite = draft.missingPointers.some(source => source.kind === "artifact" && source.selection !== undefined);
  const waitingForHistory = Boolean(activeThreadId && state.thread?.id !== activeThreadId);
  const selectAnswerHistory = useMemo(() => createAnswerHistorySelector(), []);
  const answerHistory = selectAnswerHistory(passageThreadId, state.turns);
  const draftMessagePointers = draft.messages.map(item => item.pointer);
  const showQuotedStep = useCallback(() => setMobileSurface("canvas"), []);
  const quoteReader = useTaskQuoteReader(workspace.id, passageThreadId, state.turns, taskSession.task, showQuotedStep);
  const visibleCanvas = canvasOpen || Boolean(quoteReader.active);
  const conversationModel = useConversationModel(agent, passageThreadId ? state.thread : null);
  // Reopening a waiting task also restores its Run into the conversation.
  // Task SSE can settle that question without the chat stream ever restarting.
  const finishedTask = !activeTask && passageThreadId && taskThreadId === passageThreadId
    && taskSession.task?.workspace_id === workspace.id ? taskSession.task : null;
  const settledTaskRun = state.activeRunId && finishedTask && (
    finishedTask.plan.steps.some(step => step.attempts.some(attempt => attempt.run_id === state.activeRunId))
    || finishedTask.clarifications?.some(question => question.run_id === state.activeRunId)
    || finishedTask.approvals?.some(action => action.run_id === state.activeRunId)
  ) ? state.activeRunId : null;
  useEffect(() => {
    if (settledTaskRun) void refreshThread();
  }, [settledTaskRun, refreshThread]);

  const restoringChat = (waitingForHistory && state.phase !== "error") || (!activeTask && (taskHydrating || conversationModel.pending));
  useLayoutEffect(() => {
    if (!resumeDraft || resumeDraft.key !== draftKey || !promptRef.current) return;
    if (mobileSurface !== "conversation") { setMobileSurface("conversation"); return; }
    const field = promptRef.current;
    const selection = resumeDraft.selection;
    if (selection && selection.length === field.value.length) {
      field.focus({ preventScroll: true });
      field.setSelectionRange(selection.start, selection.end, selection.direction);
    }
    resumeDraft.done();
  }, [draftKey, resumeDraft, mobileSurface]);
  const loadingNotice = locale === "zh" ? "对话还在加载，消息未发送。请稍后再发。" : "Chat is still loading. Your message wasn’t sent. Try again in a moment.";
  const composerBlocked = waitingForHistory || (activeTask ? taskSession.busy : blocked || taskHydrating ||
    conversationModel.pending || conversationModel.failed) || planning || confirmingPlan;
  const stageEnabled = Boolean(passageThreadId && !composerBlocked && !activeTask && !hasProposal && composerMode === "chat");
  const replyQuoteActions = useReplyQuoteActions(draftKey, stageEnabled ? passageThreadId : null, locale, promptRef);
  const closeQuotedStep = quoteReader.close;
  const readerQuoteActions = useMemo(() => replyQuoteActions && ({
    ...replyQuoteActions,
    focusComposer() {
      // Asking from a historical step goes to the draft. Only Back restores the source preview.
      flushSync(() => { closeQuotedStep(false); showConversation(); });
      replyQuoteActions.focusComposer();
    },
  }), [replyQuoteActions, closeQuotedStep, showConversation]);
  const taskQuoteActions = !quoteReader.active && canvasSession.task?.workspace_id === workspace.id
    && canvasSession.task.thread_id === readerQuoteActions?.threadId ? readerQuoteActions : null;
  const messageStageEnabled = Boolean(agent && (passageThreadId || !activeThreadId) && !composerBlocked && !activeTask && !hasProposal && composerMode === "chat");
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
    if (!stageEnabled || !passageThreadId) return null;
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
        const part = await alcuinApi.previewAttachmentPassage(passageThreadId, pointer, signal);
        return !signal.aborted && samePassage(pointer, part) && stageVerified(part, replacing);
      },
      focusComposer() { if (stageScope.current === draftKey) promptRef.current?.focus(); },
    };
  }, [stageEnabled, passageThreadId, draftKey, locale]);
  const citationActions = useMemo(() => stageEnabled && passageThreadId ? {
    threadId: passageThreadId,
    availableSlots: draft.citations.some(item => !item.snapshot) ? 0 : 4 - draft.citations.length,
    stageAnswers(snapshots: readonly CitationReferenceMessagePart[]) {
      if (stageScope.current !== draftKey || !composerDrafts.addAnswerSnapshots(draftKey, snapshots)) return false;
      setMobileSurface("conversation");
      return true;
    },
    stage(pointer: CitationReferencePointer) {
      if (stageScope.current !== draftKey) return false;
      if (!composerDrafts.addCitation(draftKey, pointer)) {
        throw new Error(locale === "zh" ? "一次最多比较 4 条来源，可以先移除一条。" : "Compare up to four sources at a time. Remove one to add another.");
      }
      flushSync(() => setMobileSurface("conversation"));
      return true;
    },
    has(pointer: CitationReferencePointer, answerLocator?: string) {
      return draft.citations.some(item => sameCitation(item.pointer, pointer)
        || Boolean(answerLocator && item.snapshot?.locator === answerLocator));
    },
    hasAnswer(runId: string, inputId: string) {
      return draft.citations.some(item => {
        const answer = item.snapshot && savedAnswer(item.snapshot, passageThreadId);
        return answer?.runId === runId && answer.inputId === inputId;
      });
    },
    focusComposer() { if (stageScope.current === draftKey) promptRef.current?.focus(); },
  } : null, [stageEnabled, passageThreadId, draftKey, locale, draft.citations]);
  const hasCitations = draft.citations.length > 0 || draft.messages.length > 0;
  const citationBlockReason = !hasCitations ? null : activeTask || composerMode === "plan"
    ? (locale === "zh" ? "请先移除提问来源，再进入任务。" : "Remove the question sources to continue with a task.")
    : (draft.citations.length > 0 && !passageThreadId) || draft.citations.some(item => !item.snapshot) || draft.messages.some(item => !item.snapshot)
      ? (locale === "zh" ? "请等来源加载完成，或移除无法加载的来源。" : "Wait for the sources to load, or remove an unavailable source.") : null;
  const taskAttachmentConflict = Boolean(activeTask && attachmentController.items.length > 0);
  const taskAttachmentMessage = locale === "zh"
    ? "任务引导暂不支持附件；附件仍保留在输入框，请移除后发送引导，或先停止任务再作为普通消息发送。"
    : "Task guidance cannot include attachments yet. They remain in the composer; remove them to guide the Task, or stop the Task and send a normal message.";
  const latestTurn = state.turns.at(-1);
  const canStop = !activeTask && !settledTaskRun && Boolean(state.activeRunId) && blocked;
  const stopping = canStop && Boolean(state.stop?.pending);
  const sendButtonLabel = recipient
    ? (locale === "zh" ? `补充给第 ${recipient.number} 步` : `Send guidance to step ${recipient.number}`)
    : activeTask
    ? (locale === "zh" ? "引导当前任务" : "Guide current Task")
    : state.phase === "waiting_for_input"
    ? t("Answer the question above or choose to skip")
    : state.phase === "waiting_for_approval"
    ? t("Resolve approval before sending another message")
    : composerMode === "plan" && (hasProposal && proposal.draft || recovery.saved)
    ? (locale === "zh" ? "查看当前计划" : "Review current plan")
    : composerMode === "plan"
    ? (locale === "zh" ? "生成任务计划" : "Generate task plan")
    : t(blocked ? "Agent is running" : "Send message");
  const waitingTurn = passageThreadId && !activeTask && !settledTaskRun && !stopping && latestTurn?.runId === state.activeRunId
    && latestTurn?.status === state.phase ? latestTurn : undefined;
  const pendingQuestion = waitingTurn?.status === "waiting_for_input"
    ? questionRecords(waitingTurn.events, waitingTurn.status).find(record => record.state === "pending") : undefined;
  const pendingApproval = waitingTurn?.status === "waiting_for_approval"
    ? approvalRecords(waitingTurn.events, waitingTurn.status).find(record => record.state === "pending") : undefined;
  const pendingRequest = pendingApproval ?? pendingQuestion;
  const questionId = pendingQuestion?.id;
  const approvalId = pendingApproval?.id;
  const taskQuestionId = canvasSession.task?.clarifications?.find(item => item.status === "pending")?.id;
  const taskApprovalId = canvasSession.task?.approvals?.find(item => item.state === "pending")?.id;
  useEffect(() => {
    onPendingRequestsChange?.();
  }, [workspace.id, activeThreadId, questionId, approvalId, taskQuestionId, taskApprovalId, onPendingRequestsChange]);
  const requestAction = pendingApproval
    ? (locale === "zh" ? "查看操作" : "Review action")
    : (locale === "zh" ? "前往回答" : "Go to question");
  const activeEvents = latestTurn?.events ?? [];
  const effectiveRunProfile = runProfileFromEvents(activeEvents);
  const binding = conversationModel.binding;
  const modelProfiles = useMemo(
    () => binding ? modelsForAgent(providers, binding.provider, agent?.is_chat_default === true) : [],
    [agent?.is_chat_default, binding, providers],
  );
  const modelOverride = modelSelection?.model ?? null;
  const providerOverride = modelSelection && modelSelection.provider !== binding?.provider ? modelSelection.provider : null;
  const defaultModelKey = binding ? modelChoiceId(binding.provider, binding.model) : "";
  const profileUnavailable = !activeTask && binding && isComposerPreferenceUnavailable(modelProfiles, defaultModelKey, modelSelection, reasoningEffort);
  const modelBlockReason = profileUnavailable
    ? (locale === "zh" ? "此对话所选的模型或推理强度暂不可用。请重新选择或恢复默认值。"
      : "This conversation’s model or reasoning effort is unavailable. Choose another setting or restore defaults.")
    : null;
  const effectiveModel = activeTask ? activeTask.model_override : running ? effectiveRunProfile.model ?? modelOverride : modelOverride;
  const effectiveProvider = activeTask ? activeTask.provider_override : running ? effectiveRunProfile.provider ?? providerOverride : providerOverride;
  const displayedModelValue = effectiveModel && binding ? modelChoiceId(effectiveProvider || binding.provider, effectiveModel) : "";
  const displayedReasoningValue = activeTask ? activeTask.reasoning_effort ?? ""
    : (running ? effectiveRunProfile.reasoningEffort : null) ?? reasoningEffort ?? "";
  const selectedModel = modelProfiles.find(profile => profile.id === (displayedModelValue || defaultModelKey));
  const composerModelLabel = selectedModel?.label || effectiveModel || binding?.model || t("Default");
  const hasImageAttachment = attachmentController.items.some((item) => item.kind === "image");
  const canReadImages = selectedModel?.input_modalities.includes("image") === true;
  const hasImageModel = modelProfiles.some(profile => profile.input_modalities.includes("image"));
  const imageModelNotice = !hasImageAttachment || canReadImages ? null
    : hasImageModel ? t("Choose a model that can read this image.")
    : providerCatalogError ? t("Could not check which models can read images.")
    : !providers.length ? t("Checking which models can read images…")
    : t("This chat has no image model. Remove the images to send text.");
  const passageBlockReason = draft.passagePointer && (!draft.passage || !passageThreadId)
    ? (locale === "zh" ? "请恢复或移除段落引用后再发送" : "Restore or remove the passage before sending")
    : draft.passagePointer && (activeTask || composerMode === "plan")
    ? (locale === "zh" ? "请移除段落引用后继续任务" : "Remove the passage to continue with a Task")
    : null;
  const webAllowed = webSearchAvailable && !activeTask && !hasProposal && composerMode === "chat";
  const editWebQuery = webAllowed && draft.webSource?.editing == null
    ? () => {
        const query = draft.webSource?.query ?? "";
        composerDrafts.setWebSource(draftKey, { query, editing: query });
      }
    : undefined;
  const webUnavailable = draft.webSource && !webAllowed
    ? (locale === "zh" ? "当前无法查网页，请移除网页查询后发送。" : "Web search is unavailable. Remove the web query to send.")
    : null;
  const webBlockReason = webUnavailable ?? (draft.webSource && draft.webSource.editing !== null
    ? (locale === "zh" ? "请先应用或取消网页查询。" : "Apply or cancel the web query before sending.")
    : null);
  const draftInput = prompt.trim() || draft.webSource?.query || "";
  const attachmentBlockReason = webUnavailable ?? citationBlockReason ?? passageBlockReason ?? (draft.missingSources.length
    ? (locale === "zh" ? "请确认草稿来源后再发送" : "Review the draft sources before sending")
    : taskAttachmentConflict
    ? taskAttachmentMessage
    : attachmentController.busy
    ? t("Wait for attachments to finish")
    : attachmentController.hasErrors
      ? t("Retry or remove failed attachments")
      : imageModelNotice);
  const sendBlockReason = modelBlockReason ?? attachmentBlockReason ?? webBlockReason;
  const composerNotice = modelBlockReason ?? (!draft.missingSources.length ? attachmentBlockReason : null);
  const showImageRecovery = Boolean(imageModelNotice && composerMode === "chat" && !activeTask &&
    (composerNotice === imageModelNotice || composerNotice === modelBlockReason && modelBlockReason));
  const pendingFollowup = draft.pendingFollowup === draft.revision;
  const sendDisabled = composerBlocked || pendingFollowup || staleRecipient || Boolean(sendBlockReason) ||
    Boolean(draft.questionRevision && (!prompt.trim() || activeTask || hasProposal || composerMode !== "chat")) ||
    (!draftInput && (hasCitations || Boolean(draft.passagePointer) || Boolean(activeTask) || attachmentController.items.length === 0)) ||
    Boolean(activeTask && !taskCanAcceptGuidance);
  const writingDuringReply = Boolean(passageThreadId && !activeTask && !hasProposal && composerMode === "chat"
    && state.phase === "streaming" && state.activeRunId && latestTurn?.runId === state.activeRunId
    && (latestTurn.status === "queued" || latestTurn.status === "running"));
  const canFollowUp = Boolean(agent && passageThreadId && !activeTask && !settledTaskRun && !hasProposal &&
    composerMode === "chat" && !planning && !confirmingPlan && !restoringChat && !conversationModel.failed &&
    !session.connectionRecovery && !draft.questionRevision && !draft.guidanceTarget && !stopping && !pendingRequest &&
    !pendingFollowup && !sendBlockReason && draftInput);
  const canInterrupt = writingDuringReply && canFollowUp && !state.stop && !state.error;
  const turnKey = `${state.thread?.id ?? "new"}:${latestTurn?.id ?? "empty"}`;
  const { anchorRef, endRef, scrollRef: timelineRef, readingOriginRef, followingRef, spacerPx, canJumpToLatest, jumpToLatest, holdPosition } = usePinnedTurnScroll(
    turnKey,
    activeEvents.length + (running ? 1 : 0),
    Boolean(agent),
    latestTurn?.followupDelivery === "after_reply" && latestTurn.followupToRunId
      ? `${state.thread?.id}:${latestTurn.followupToRunId}` : undefined,
  );
  useConversationReadingPlace(workspace.id, state.turns.length ? passageThreadId : null,
    Boolean(destination || searchPosition || (passageThreadId && branchReadingPlace(workspace.id, passageThreadId))), timelineRef, followingRef, readingOriginRef, holdPosition);

  useLayoutEffect(() => {
    const timeline = timelineRef.current;
    if (!timeline || !searchPosition || passageThreadId !== searchPosition.threadId) return;
    if (destination) setDismissedLocation(destination);
    const frame = requestAnimationFrame(() => {
      holdPosition();
      restoreChatPosition(timeline, searchPosition);
      onSearchPositionRestored();
    });
    return () => cancelAnimationFrame(frame);
  }, [destination, holdPosition, onSearchPositionRestored, passageThreadId, searchPosition, timelineRef]);
  const citationReturnRef = useRef<CanvasCitationHandle>(null);
  const artifactPanelRef = useRef<HTMLDivElement>(null);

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

  useLayoutEffect(() => {
    if (viewScopeRef.current.key !== draftKey) {
      viewScopeRef.current = { key: draftKey };
      window.clearTimeout(toastTimer.current);
      setToast(null);
      interruptRequest.current = null;
      setInterrupting(false);
      setMediaPanel(null);
      setReviewOrigin(null);
    }
    confirmationRef.current = false;
    setConfirmingPlan(false);
    setDocumentReferenceError(null);
  }, [draftKey]);

  useEffect(() => {
    // Hydration and repeated effects must preserve the user's current panel.
    if (canvasScope.current.workspaceId === workspace.id && canvasScope.current.threadId === activeThreadId) return;
    canvasScope.current = { workspaceId: workspace.id, threadId: activeThreadId };
    userSelectedCanvasRef.current = false;
    setActivityRun(null);
    liveArtifactRun.current = null;
    setCanvasOpen(false);
    setCanvasTab("artifact");
    setMobileSurface("conversation");
  }, [workspace.id, activeThreadId]);


  useEffect(() => {
    if (state.activeRunId && state.thread?.id === activeThreadId) liveArtifactRun.current = state.activeRunId;
  }, [activeThreadId, state.activeRunId, state.thread?.id]);

  useEffect(() => {
    if (!artifactEnabled || !artifactBelongsToLatestTurn || userSelectedCanvasRef.current) return;
    // A saved document is available from its message; only fresh work opens the canvas on its own.
    if (!artifactEvent || liveArtifactRun.current !== artifactEvent.run_id) return;
    liveArtifactRun.current = null;
    setCanvasTab("artifact");
    setCanvasOpen(true);
  }, [artifactEnabled, artifactBelongsToLatestTurn, artifactEvent]);

  useEffect(() => {
    if (taskRoute || taskSession.task || hasProposal || canvasTab !== "task") return;
    setCanvasTab("artifact");
  }, [canvasTab, taskRoute, taskSession.task, hasProposal]);

  useEffect(() => {
    if (!hasProposal) return;
    setCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  }, [hasProposal, activeThreadId]);

  // Resolve a visit once. Streaming updates must not pull someone back from another tab.
  const revealTask = useEffectEvent(() => {
    quoteReader.close(false);
    userSelectedCanvasRef.current = true;
    setCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
    if (!routeTask) return;
    const landing = taskLinkLanding(routeTask);
    if ("stepId" in landing) selectTaskStep(landing.stepId);
    else if ("documentTab" in landing && routeTask.current_step_id) selectTaskStep(routeTask.current_step_id);
    setTaskLanding(landing);
  });
  const routeTaskId = routeTask?.id;
  useEffect(() => {
    if (taskRoute) revealTask();
  }, [taskRoute, routeTaskId]);

  const extensionBlocks = useMemo(
    () => agent ? resolveExtensionUIBlocks(agent, extensions) : [],
    [agent, extensions],
  );
  useEffect(() => {
    if (canvasTab === "extensions" && extensionBlocks.length === 0) setCanvasTab("artifact");
  }, [canvasTab, extensionBlocks.length]);
  const contextSkillCount = useMemo(() => {
    const enabledVersions = new Set(skills.filter((skill) => skill.enabled).map((skill) => skill.current_version_id));
    return (agent?.definition.skills ?? []).filter((binding) => enabledVersions.has(binding.skill_version_id)).length;
  }, [agent, skills]);
  const contextRuleCount = useMemo(() => {
    const boundVersions = new Set((agent?.definition.rules ?? []).map((binding) => binding.rule_version_id));
    return new Set(rules.filter((rule) => rule.enabled && (rule.scope === "workspace" || boundVersions.has(rule.current_version_id))).map((rule) => rule.current_version_id)).size;
  }, [agent, rules]);
  function openExtensionForm(key: string) {
    userSelectedCanvasRef.current = true;
    setCanvasTab("extensions");
    setCanvasOpen(true);
    setMobileSurface("canvas");
    requestAnimationFrame(() => {
      const form = document.querySelector<HTMLElement>(`#canvas-panel-extensions [data-ui-block="${CSS.escape(key)}"]`);
      form?.querySelector<HTMLElement>("input, select, textarea, button")?.focus();
    });
  }

  const openContextLedger = () => {
    userSelectedCanvasRef.current = true;
    setCanvasTab("context");
    setCanvasOpen(true);
    setMobileSurface("canvas");
    requestAnimationFrame(() => document.getElementById("canvas-tab-context")?.focus({ preventScroll: true }));
  };

  const selectCanvasTab = (tab: CanvasTab) => {
    if (quoteReader.active) quoteReader.close(false);
    userSelectedCanvasRef.current = true;
    setCanvasTab(tab);
  };

  const openTaskCanvas = () => {
    setDismissedLocation(destination ?? null);
    const landing = taskPlanLanding(taskSession.task);
    if ("stepId" in landing) taskSession.selectStep(landing.stepId);
    setTaskLanding(landing);
    selectCanvasTab("task");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  };

  const openCanvas = () => {
    setCanvasOpen(true);
    setMobileSurface("canvas");
  };

  const closeCanvas = () => {
    if (taskRoute) {
      setDismissedLocation(taskRoute);
      setTaskLanding({ documentTab: "plan" });
    }
    if (quoteReader.active) quoteReader.close();
    liveArtifactRun.current = null;
    setCanvasOpen(false);
    setMobileSurface("conversation");
  };

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);
  const showToast = useCallback((message: string, duration = 4000, runId?: string) => {
    window.clearTimeout(toastTimer.current);
    setToast({ message, runId });
    toastTimer.current = window.setTimeout(() => setToast(null), duration);
  }, []);
  const beginQuestionRevision = useCallback((runId: string, text: string, model?: ComposerModel) => {
    if (stageScope.current !== draftKey) return;
    const effort = composerDrafts.read(draftKey).reasoningEffort;
    const started = flushSync(() => composerDrafts.beginQuestionRevision(draftKey, { runId, originalText: text }, model ? {
      modelSelection: { provider: model.provider, model: model.model },
      reasoningEffort: effort && model.reasoning_efforts.includes(effort) ? effort : null,
    } : undefined));
    if (!started) {
      showToast(locale === "zh" ? "草稿中已有资料。请先发送草稿或移除资料，再改问。"
        : "Your draft already contains material. Send it or clear the material before revising a question.");
      return;
    }
    setUnavailableRevision(null);
    const field = promptRef.current;
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(field.value.length, field.value.length);
  }, [draftKey, locale, showToast]);
  const { send } = session;
  const sendAnswerUpdate = useCallback<NonNullable<React.ContextType<typeof SendAnswerUpdate>>>(
    (target, value, accepted) => send(value, [], {
      runOptions: { modelOverride, providerOverride, reasoningEffort },
      answerUpdate: target,
      onAccepted: () => setDocumentReferenceError(null),
      onRunAccepted: run => {
        liveArtifactRun.current = run.id;
        accepted(run.id);
      },
    }), [send, modelOverride, providerOverride, reasoningEffort],
  );
  const sendReplyCorrection = useCallback<SendReplyCorrection>(
    (source, instruction, accepted) => send(instruction, [], {
      runOptions: { modelOverride, providerOverride, reasoningEffort },
      replyCorrection: source,
      onRunAccepted: run => {
        liveArtifactRun.current = run.id;
        accepted(run.id);
      },
    }), [send, modelOverride, providerOverride, reasoningEffort],
  );
  const canRetryModel = stageEnabled && !draft.questionRevision && !mediaPanel && !running && !interrupting && !providerCatalogError;
  const replyModels = useMemo(() => passageThreadId ? {
    workspaceId: workspace.id, threadId: passageThreadId, models: modelProfiles.filter(model => model.input_modalities.includes("text")),
    turns: state.turns, stage: canRetryModel ? beginQuestionRevision : null,
  } : null, [workspace.id, passageThreadId, modelProfiles, state.turns, canRetryModel, beginQuestionRevision]);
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
      setToast(current => current?.message === editNotice ? null : current);
    }
    artifactPanelRef.current?.focus({ preventScroll: true });
    return true;
  };
  const showActivity = useCallback((runId: string) => {
    closeQuotedStep(false);
    userSelectedCanvasRef.current = true;
    setActivityRun(runId);
    setCanvasTab("trace");
    setCanvasOpen(true);
    setMobileSurface("canvas");
  }, [closeQuotedStep, setActivityRun, setCanvasTab, setCanvasOpen, setMobileSurface]);
  const origin = useCitationNavigation(JSON.stringify([draftKey, turnKey]), passageThreadId, timelineRef, readingOriginRef, setMobileSurface, returnToCanvas, () => {
    selectCanvasTab("task");
    openCanvas();
  }, showActivity);
  const { clearActivityVisit } = origin;
  const replyActivity = useMemo(() => passageThreadId ? {
    threadId: passageThreadId,
    open(runId: string) {
      clearActivityVisit();
      showActivity(runId);
      requestAnimationFrame(() => document.getElementById("canvas-tab-trace")?.focus({ preventScroll: true }));
    },
  } : null, [passageThreadId, clearActivityVisit, showActivity]);
  const copyResponse = useCallback((text: string) => navigator.clipboard.writeText(text), []);
  const selectHistory = useMemo(() => createHistorySelector(), []);
  const correctionHistory = selectHistory(passageThreadId, state.turns);
  const correctionScope = useMemo(() => passageThreadId && correctionHistory
    ? { threadId: passageThreadId, history: correctionHistory, onCopy: copyResponse }
    : null, [passageThreadId, correctionHistory, copyResponse]);
  const fromOriginalReply = returnTo && "speaker" in returnTo && returnTo.speaker === "assistant"
    && destination?.kind === "message" && destination.speaker === "assistant" && returnTo.threadId === passageThreadId
    && correctionScope?.history.links(returnTo.runId, destination.runId);

  async function submit(input = prompt, asNewMessage = false) {
    if (interruptRequest.current || pendingFollowup || staleRecipient) return;
    const value = input.trim() || draft.webSource?.query || "";
    if (restoringChat && value) {
      showToast(loadingNotice);
      return;
    }
    if (!activeTask && conversationModel.failed) return;
    if (waitingForHistory || webBlockReason || modelBlockReason) return;
    if (draft.questionRevision && (!input.trim() || activeTask || hasProposal || composerMode !== "chat")) return;
    if (asNewMessage && (unavailableRevision?.key !== draftKey || unavailableRevision.runId !== draft.questionRevision?.runId)) return;
    const submissionScope = viewScopeRef.current;
    const stillInSubmission = () => viewScopeRef.current === submissionScope;
    if (draft.missingSources.length || passageBlockReason || citationBlockReason || ((draft.passagePointer || hasCitations) && !value)) return;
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
        showToast(locale === "zh" ? "请先开始或继续任务，再补充要求。" : "Start or resume the task before adding guidance.");
        return;
      }
      try {
        await taskSession.intervene(value, draft.guidanceTarget, () => { composerDrafts.acceptText(draftKey, draft.revision); });
        if (!stillInSubmission()) return;
        promptRef.current?.focus({ preventScroll: true });
      } catch {
        if (!stillInSubmission()) return;
        showToast(guidanceFailure(locale === "zh"));
      }
      return;
    }
    if (blocked || taskHydrating) return;
    if (attachmentBlockReason) {
      showToast(attachmentBlockReason);
      return;
    }
    await sendChatDraft(value, { asNewMessage });
  }

  async function stopAndSend() {
    const runId = state.activeRunId;
    if (!canInterrupt || !runId || interruptRequest.current || composerDrafts.read(draftKey) !== draft) return;
    const request = { runId, scope: viewScopeRef.current };
    const trigger = document.activeElement;
    const usedKeyboard = trigger instanceof HTMLElement && trigger.matches(":focus-visible");
    interruptRequest.current = request;
    setInterrupting(true);
    const release = () => {
      if (interruptRequest.current === request) {
        interruptRequest.current = null;
        setInterrupting(false);
        if (usedKeyboard) requestAnimationFrame(() => {
          if (viewScopeRef.current === request.scope && (document.activeElement === trigger || document.activeElement === document.body)) {
            promptRef.current?.focus({ preventScroll: true });
          }
        });
      }
    };
    try {
      const settled = await session.stopForFollowup(runId);
      if (interruptRequest.current !== request || request.scope !== viewScopeRef.current) return;
      if (!settled) {
        showToast(locale === "zh" ? "草稿已保留，请查看上一条回复的状态后再发送。" : "Draft kept. Check the previous reply before sending.");
        return;
      }
      if (composerDrafts.read(draftKey) !== draft) {
        showToast(locale === "zh" ? "草稿已修改，确认后即可发送。" : "Your draft changed. Send it when you’re ready.");
        return;
      }
      await sendChatDraft(draftInput, { followupToRunId: runId, onAccepted: release });
    } finally { release(); }
  }

  async function sendChatDraft(value: string, { followupToRunId, followupDelivery, onAccepted, asNewMessage }: {
    followupToRunId?: string; followupDelivery?: "after_reply"; onAccepted?: () => void; asNewMessage?: boolean;
  } = {}) {
    if (!agent) return;
    const scope = viewScopeRef.current;
    const release = followupToRunId ? composerDrafts.beginFollowup(draftKey, draft.revision) : null;
    if (followupToRunId && !release) return;
    try {
      setDocumentReferenceError(null);
      await session.send(value, attachmentController.readyResources, {
        runOptions: { modelOverride, providerOverride, reasoningEffort, followupToRunId, followupDelivery,
          revisesRunId: asNewMessage ? undefined : draft.questionRevision?.runId, webQuery: draft.webSource?.query || undefined },
        passageReference: draft.passage ?? undefined,
        messageReferences: draft.messages.flatMap(item => item.snapshot ? [item.snapshot] : []),
        citationReferences: draft.citations.flatMap(item => item.snapshot ? [item.snapshot] : []),
        artifactReferences: selectedReference ? [selectedReference] : [],
        onRunAccepted: (run) => {
          liveArtifactRun.current = run.id;
          onAccepted?.();
          const acceptedKey = composerDraftKey(workspace.id, agent.id, run.thread_id);
          const current = composerDrafts.read(acceptedKey);
          const cleared = composerDrafts.acceptText(acceptedKey, draft.revision);
          release?.();
          if (followupToRunId && viewScopeRef.current !== scope && viewScopeRef.current.key === acceptedKey) {
            void session.refresh();
          }
          attachmentController.clearAccepted(attachmentController.readyResources.map((resource) => resource.id), acceptedKey);
          // Accepted upload IDs are now bound to the sent message. Subsequent edits stay in the draft.
          if (draft.questionRevision && !cleared) return;
          if (draft.webSource) composerDrafts.acceptWebSource(acceptedKey, draft.webSource);
          if (cleared && draft.passagePointer) composerDrafts.removePassage(acceptedKey, draft.passagePointer);
          if (cleared && draft.messages.length) composerDrafts.removeMessages(acceptedKey, draft.messages);
          if (cleared && hasCitations) composerDrafts.removeCitations(acceptedKey, draft.citations);
          if (current.reference === selectedReference) composerDrafts.setReference(acceptedKey, null);
          if (cleared && draft.voiceTranscribed && current.voice === draft.voice) composerDrafts.setVoice(acceptedKey, null);
        },
        onAccepted: () => setDocumentReferenceError(null),
      });
    } catch (error) {
      if (viewScopeRef.current !== scope) return;
      if (draft.questionRevision && error instanceof AlcuinApiError && error.detail && typeof error.detail === "object"
        && "code" in error.detail && error.detail.code === "question_revision_unavailable") {
        setUnavailableRevision({ key: draftKey, runId: draft.questionRevision.runId });
        return;
      }
      if (draft.webSource && error instanceof AlcuinApiError) {
        const webError = webQueryRejection(error);
        if (webError) { showToast(t(webError)); return; }
      }
      const referenceError = artifactReferenceError(error);
      if (referenceError) {
        setDocumentReferenceError(referenceError);
        setReferenceRefresh((value) => value + 1);
      }
      else if (followupToRunId && error instanceof AlcuinApiError && error.status === 409) {
        showToast(locale === "zh" ? "对话已更新。草稿仍在，查看最新回复后可以再发。" : "The conversation changed. Review the latest reply before sending your draft.");
        await session.refresh();
      } else if (followupDelivery && (!(error instanceof AlcuinApiError) || error.status >= 500)) {
        // A lost response may still have created a turn. Read back, never re-post.
        showToast(locale === "zh" ? "没有收到发送确认。草稿已保留，重发前请先查看最新消息。"
          : "No send confirmation. Your draft is saved. Check the latest messages before sending again.", 6000);
        await session.refresh();
      } else showToast(error instanceof Error ? error.message : t("Run failed"));
    } finally {
      release?.();
    }
  }

  const afterReply = useAfterReply({
    state, draftKey, draft,
    eligible: canFollowUp && !interrupting && !mediaPanel,
    send: runId => void sendChatDraft(draftInput, { followupToRunId: runId, followupDelivery: "after_reply" }),
    notify: () => showToast(locale === "zh" ? "自动发送已取消，草稿已保留。" : "Auto-send cancelled. Your draft is still here.", 2500),
  });

  async function createTaskFromPrompt() {
    if (draft.guidanceTarget) return;
    if (hasProposal && proposal.draft) { openTaskCanvas(); return; }
    if (recovery.saved) { await resumePlan(); return; }
    if (recovery.unavailable || recovery.persistence === "loading") {
      showToast(locale === "zh" ? "请先查看上次的计划草稿。" : "Check your saved plan first.");
      return;
    }
    const value = prompt.trim();
    if (modelBlockReason || draft.questionRevision || draft.webSource || hasCitations || draft.passagePointer || !value || activeTask || taskSession.busy || blocked || planning || confirmingPlan) return;
    if (selectedReference) { setDocumentReferenceError("Document references are available in Chat, not in a Task or plan."); return; }
    if (attachmentController.items.length > 0) {
      showToast(locale === "zh" ? "创建任务前请先移除附件；附件仍保留在输入框中。" : "Remove attachments before creating a Task. They remain in the composer.");
      return;
    }
    try {
      openTaskCanvas();
      proposalTextRevision.current = draft.revision;
      await proposal.generate(value, {
        model_override: modelOverride,
        provider_override: providerOverride,
        reasoning_effort: reasoningEffort,
      });
    } catch (error) {
      showToast(error instanceof Error ? error.message : (locale === "zh" ? "创建任务失败" : "Unable to create Task"));
    }
  }

  function useDocumentInConversation(artifact: ArtifactResource, instruction?: string, selection?: ArtifactSelection) {
    if (!agent || composerBlocked || activeTask || composerMode !== "chat" || artifact.workspace_id !== workspace.id || artifact.thread_id !== activeThreadId || state.thread?.id !== activeThreadId) return;
    const sourceStatus = state.turns.find((turn) => turn.runId === artifact.source_run_id)?.status;
    const reference = draftReference(artifact, sourceStatus === "submitting" ? undefined : sourceStatus);
    if (selection) composerDrafts.setSelectedRewrite(draftKey, { ...reference, selection });
    else setDocumentReference(reference);
    flushSync(() => {
      if (instruction) setPrompt(text => selection && text.trim() ? text : appendComposerInstruction(text, instruction));
      setDocumentReferenceError(null);
      setMobileSurface("conversation");
    });
    promptRef.current?.focus();
  }

  function parkPlan() {
    // Only retire the prompt used to make this plan. A later chat draft is independent.
    if (proposalTextRevision.current !== null && composerMode === "plan" &&
      composerDrafts.acceptText(draftKey, proposalTextRevision.current)) setComposerMode("chat");
    proposal.cancel();
    closeCanvas();
  }

  async function resumePlan() {
    const saved = recovery.saved;
    if (!saved || !passageThreadId || taskSession.busy || confirmingPlan || confirmationRef.current) return;
    const view = viewScopeRef.current;
    if (saved.submitting) {
      confirmationRef.current = true;
      setConfirmingPlan(true);
      try {
        const receipt = await alcuinApi.checkTaskSubmission(passageThreadId, saved.submissionId);
        if (viewScopeRef.current !== view) return;
        if (receipt.task_id) {
          const currentTask = taskSession.task?.id === receipt.task_id ? taskSession.task : await taskSession.refresh();
          if (viewScopeRef.current !== view) return;
          if (!currentTask) throw new Error("Task unavailable");
          recovery.clear();
          if (composerMode === "plan" && prompt.trim() === saved.proposal.goal &&
            composerDrafts.acceptText(draftKey, draft.revision)) setComposerMode("chat");
          if (currentTask.id !== receipt.task_id) {
            showToast(locale === "zh" ? "这份计划已提交。当前对话已有更新的任务。" : "Plan already submitted. A newer task is open in this chat.");
            return;
          }
          openTaskCanvas();
          showToast(locale === "zh" ? "任务已创建，已跳过重复提交。" : "Task already created. No duplicate was sent.");
          return;
        }
        if (receipt.task_id !== null) throw new Error("Missing receipt");
      } catch {
        if (viewScopeRef.current === view) showToast(locale === "zh" ? "暂时无法核对，草稿已保留。" : "Couldn’t verify submission. Your draft is still here.");
        return;
      } finally {
        if (viewScopeRef.current === view) { confirmationRef.current = false; setConfirmingPlan(false); }
      }
    }
    if (activeTask || blocked) return;
    const current = composerDrafts.read(draftKey);
    proposalTextRevision.current = null;
    if (current.revision === draft.revision && simpleDraft && !draft.questionRevision && !draft.webSource &&
      !attachmentController.items.length && (!prompt || composerMode === "plan" && prompt.trim() === saved.proposal.goal)) {
      if (!prompt) setPrompt(saved.proposal.goal);
      setComposerMode("plan");
      proposalTextRevision.current = composerDrafts.read(draftKey).revision;
    }
    proposal.resume(saved);
    openTaskCanvas();
  }

  const confirmationBlocked = Boolean(!recovery.key || proposal.refinement || proposal.requestText?.trim() || hasCitations || draft.passagePointer || activeTask || blocked || taskSession.busy);
  async function confirmPlan() {
    if (!proposal.draft || !proposal.submissionId || confirmationRef.current || confirmationBlocked) return;
    const viewScope = viewScopeRef.current;
    const revision = proposalTextRevision.current;
    confirmationRef.current = true;
    setConfirmingPlan(true);
    let accepted = false;
    try {
      if (!await recovery.markSubmitting() || viewScopeRef.current !== viewScope) return;
      const { task, created } = await taskSession.createTask({
        goal: proposal.draft.goal.trim(), submission_id: proposal.submissionId, ...proposal.profile,
        steps: proposal.draft.steps,
      }, () => {
        accepted = true;
        recovery.clear();
        if (revision !== null) composerDrafts.acceptText(draftKey, revision);
      });
      if (viewScopeRef.current !== viewScope) return;
      proposal.cancel();
      if (revision !== null) setComposerMode("chat");
      openTaskCanvas();
      if (created && task.status === "ready") await taskSession.sendCommand("start", undefined, undefined, task.id);
      else showToast(locale === "zh" ? "已找到原任务，未重复执行。" : "Found the original task. It wasn’t started again.");
    } catch (error) {
      if (viewScopeRef.current !== viewScope || (error instanceof DOMException && error.name === "AbortError")) return;
      if (!accepted && (!(error instanceof AlcuinApiError) || error.status >= 500 || error.status === 409)) {
        proposal.cancel();
        closeCanvas();
        showToast(locale === "zh" ? "没收到提交结果，先核对任务是否已创建。" : "No confirmation received. Check the submission before trying again.");
        return;
      }
      if (!accepted) void recovery.markSubmitting(false);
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

  function attachVoiceSource(excerpt: VoiceExcerpt) {
    if (viewScopeRef.current.key !== draftKey) return locale === "zh" ? "当前对话已切换。" : "The conversation has changed.";
    const [issue] = attachmentController.addFiles([voiceExcerptFile(excerpt, locale)]);
    return issue ? attachmentIssueMessage(issue, t) : null;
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

  const onDecision = useCallback(async (runId: string, approvalId: string, decision: "approved" | "denied", note?: string, correction?: string) => {
    const view = viewScopeRef.current;
    const pending = approvalsInFlight.current;
    if (view.key !== draftKey || pending.has(draftKey)) throw new Error(t("Unable to record your decision. Try again."));
    pending.add(draftKey);
    setBusyApprovals(new Set(pending));
    try {
      await alcuinApi.decideApproval(runId, approvalId, decision, note, correction);
      if (viewScopeRef.current === view) await onRunCreated(runId);
      if (viewScopeRef.current.key === draftKey) await refreshThread();
      if (viewScopeRef.current === view) {
        const message = correction ? "Action declined and changes requested"
          : decision === "approved" ? "Your permission was recorded" : "This action was declined";
        showToast(t(message), 2200, runId);
      }
    } catch (error) {
      // The server may have saved the decision before the connection failed.
      // Refresh first so the user cannot unknowingly submit it twice.
      if (viewScopeRef.current.key === draftKey) await refreshThread();
      throw error;
    } finally {
      pending.delete(draftKey);
      setBusyApprovals(new Set(pending));
      if (viewScopeRef.current !== view) onPendingRequestsChange?.();
    }
  }, [draftKey, onPendingRequestsChange, onRunCreated, refreshThread, showToast, t]);

  const onAnswer = useCallback(async (runId: string, inputId: string, answer: string, skip: boolean, reply?: MessageReferencePart) => {
    const view = viewScopeRef.current;
    try {
      await alcuinApi.answerInput(runId, inputId, answer, skip, reply && { reply });
      if (viewScopeRef.current === view) await onRunCreated(runId);
    } finally {
      // Reconcile an uncertain network response in the conversation where it was submitted.
      if (viewScopeRef.current.key === view.key) await refreshThread();
      if (viewScopeRef.current !== view) onPendingRequestsChange?.();
    }
  }, [onPendingRequestsChange, onRunCreated, refreshThread]);

  useEffect(() => {
    if (!agent?.id || activeThreadId || new URLSearchParams(window.location.search).get("thread") !== "new") return;
    if (window.matchMedia("(pointer: fine)").matches && document.activeElement === document.body) {
      promptRef.current?.focus({ preventScroll: true });
    }
  }, [agent?.id, activeThreadId]);

  if (!agent) return <div className="loading-state" role="status">{locale === "zh" ? "正在准备对话…" : "Preparing your conversation…"}</div>;

  const changeModel = (value: string) => {
    const profile = modelProfiles.find(candidate => candidate.id === (value || defaultModelKey));
    if (value && !profile) return;
    composerDrafts.setModelControls(draftKey, value && profile ? { provider: profile.provider, model: profile.model } : null,
      reasoningEffort && profile?.reasoning_efforts.includes(reasoningEffort) ? reasoningEffort : null);
  };

  const changeEffort = (effort: ReasoningEffort | null) => {
    composerDrafts.setModelControls(draftKey, composerDrafts.read(draftKey).modelSelection, effort);
  };

  const canReturnToComparison = canvasTab === "artifact" && reviewOrigin?.scope === draftKey;

  function chooseGuidanceStep(stepId: string | null) {
    if (viewScopeRef.current.key !== draftKey || (stepId && (!activeTask || !taskCanAcceptGuidance))) return;
    flushSync(() => {
      composerDrafts.setGuidanceTarget(draftKey, stepId && activeTask ? { taskId: activeTask.id, stepId } : null);
      setMobileSurface("conversation");
    });
    promptRef.current?.focus({ preventScroll: true });
  }

  function restoreGuidance(id: string) {
    if (!activeTask || !taskCanAcceptGuidance || taskSession.busy || activeTask.id !== canvasSession.task?.id
      || activeTask.thread_id !== passageThreadId || activeTask.workspace_id !== workspace.id
      || viewScopeRef.current.key !== draftKey) return;
    const item = activeTask.interventions?.find(row => row.id === id && row.task_id === activeTask.id
      && row.status === "rejected" && row.reason === "withdrawn");
    if (!item) return;
    const existing = composerDrafts.read(draftKey);
    if ((existing.text.trim() || existing.guidanceTarget) && (existing.guidanceTarget?.stepId !== (item.requested_step_id ?? undefined)
      || (existing.guidanceTarget && existing.guidanceTarget.taskId !== activeTask.id))) {
      showToast(locale === "zh" ? "草稿和这条补充的接收步骤不同，请先处理草稿。" : "The draft has a different destination. Finish it before restoring this guidance.");
      return;
    }
    flushSync(() => {
      if (item.requested_step_id) composerDrafts.setGuidanceTarget(draftKey, { taskId: activeTask.id, stepId: item.requested_step_id });
      setPrompt(current => appendComposerInstruction(current, item.message));
      setMobileSurface("conversation");
    });
    const field = promptRef.current;
    if (!field) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
    field.scrollTop = field.scrollHeight;
  }

  const inlineTaskStatus = hasProposal && !activeTask ? null : <TaskInlineStatus
    projection={taskSession.state.projection} phase={taskSession.state.phase}
    pendingCommands={taskSession.state.pendingCommands} onCommand={controlTask}
    onGuidance={() => {
      if (!taskId) return;
      setDismissedLocation(destination ?? null);
      setTaskLanding({ guidanceTaskId: taskId });
      selectCanvasTab("task");
      setCanvasOpen(true);
      setMobileSurface("canvas");
    }}
    onOpen={showResult => {
      openTaskCanvas();
      if (showResult && taskId) setTaskLanding({ resultTaskId: taskId });
    }}
  />;
  const backToTask = canvasTab === "artifact" && taskReader.hasOrigin && !canReturnToComparison;
  const blankConversation = !activeThreadId && !state.turns.length && !hasProposal && !taskSession.task;
  const simpleDraft = !draft.guidanceTarget && !mediaPanel && !draft.voiceReviews.length && !draft.messages.length && !draft.citations.length
    && !draft.passagePointer && !selectedReference && !draft.missingPointers.length && !draft.missingSources.length;
  const planConversation = hasProposal && !activeTask && !taskDestination;
  const planComposer = planConversation && proposal.draft && composerMode === "plan" && simpleDraft && !pendingRequest &&
    !draft.questionRevision && !draft.webSource && !attachmentController.items.length && prompt.trim() === proposal.goal;
  const planModel = proposal.model ? modelProfiles.find(item => item.model === proposal.model &&
    item.provider === (proposal.profile.provider_override ?? binding?.provider))?.label ?? proposal.model : composerModelLabel;
  const entryLayout = blankConversation && simpleDraft && !canvasOpen && !state.error
    && !waitingForHistory && state.phase !== "loading";
  const assistantName = explicitAssistant || !agent.is_chat_default
    ? (agent.is_chat_default && agent.name === "Alcuin Starter" ? "Alcuin" : agent.name)
    : undefined;
  const branchVisit = destination?.kind === "message" && destination.branchVisit?.workspaceId === workspace.id
    && destination.threadId === passageThreadId ? destination.branchVisit : undefined;
  const questionOrigin = returnTo && "inputId" in returnTo && !origin.fromActivity ? returnTo : null;
  const citationOrigin = returnTo && "speaker" in returnTo && returnTo.speaker === "assistant" &&
    returnTo.citation && !origin.fromActivity ? returnTo : null;
  const returnInComposer = questionOrigin && questionOrigin.runId === waitingTurn?.runId && questionOrigin.inputId === questionId;
  const passageOrigin = questionOrigin ?? citationOrigin;
  const backToPassage = passageOrigin && <Link ref={passageReturnLink} data-back-to-question={questionOrigin ? "" : undefined}
    aria-keyshortcuts="Escape" className={returnInComposer ? undefined : entryStyles.backToResults}
    href={messageReturnHref(passageOrigin)} scroll={false}>
    <Undo2 size={15} aria-hidden />{questionOrigin
      ? (locale === "zh" ? "返回提问" : "Back to question")
      : (locale === "zh" ? "返回引用处" : "Back to citation")}
  </Link>;
  const branchOrigin = passageThreadId ? state.thread?.branch_origin : null;
  const planLanding = !state.turns.length && !taskSession.task && !branchOrigin && !taskHydrating && Boolean(recovery.saved);
  const draftReturn = !hasProposal && !pendingRequest && !taskDestination && (recovery.saved || recovery.unavailable) &&
    <PlanDraftReturn key={recovery.key} recovery={recovery} checking={confirmingPlan} landing={planLanding}
      disabled={taskSession.busy || Boolean((activeTask || blocked) && !recovery.saved?.submitting)}
      onResume={() => void resumePlan()} />;
  const welcome = <StudioWelcome assistantName={assistantName} />;
  const threadHeading = activeThreadTitle ?? state.thread?.title ?? t("New thread");
  const hasActivity = Boolean(passageThreadId || activeEvents.length);
  const revisionRunId = draft.questionRevision?.runId;
  const revisionOrigin = revisionRunId ? state.turns.find(turn => turn.runId === revisionRunId) : undefined;
  return (
    <CorrectionHistoryContext.Provider value={correctionScope}>
    <AnswerHistoryContext.Provider value={answerHistory}>
    <CitationThreadContext.Provider value={passageThreadId}><CitationNavigationContext.Provider value={origin.navigation}><CitationFollowupContext.Provider value={citationActions}><PassageFollowupContext.Provider value={passageActions}>
    <div className={clsx("studio-layout", !visibleCanvas && "canvas-closed")}>
      {entryLayout ? <div className={entryStyles.phoneEntryBrand}>Alcuin</div> :
      <div className="mobile-studio-switch" role="tablist" aria-label={t("Studio panel")}>
        <button id="mobile-conversation-tab" role="tab" aria-controls="studio-conversation-panel" aria-selected={mobileSurface === "conversation"} className={clsx(mobileSurface === "conversation" && "active")} onClick={() => {
          if (quoteReader.active && mobileSurface === "canvas") {
            quoteReader.close();
            showConversation();
          } else if (mobileSurface === "canvas" && pendingRequest) {
            flushSync(showConversation);
            goToPendingRequest();
          } else if (blankConversation && mobileSurface === "canvas") {
            closeCanvas();
            requestAnimationFrame(() => mediaTrigger.current?.focus({ preventScroll: true }));
          } else showConversation();
        }}>{t("Chat")}{pendingRequest && mobileSurface === "canvas" && <span className="question-tab-label">{pendingApproval
          ? (locale === "zh" ? "待确认" : "Needs review") : (locale === "zh" ? "待回答" : "Needs an answer")}</span>}</button>
        <button id="mobile-canvas-tab" role="tab" aria-controls="studio-canvas-panel" aria-selected={mobileSurface === "canvas"} className={clsx(mobileSurface === "canvas" && "active")} onClick={quoteReader.active ? showQuotedStep : openCanvas}>{t("Canvas")}</button>
      </div>}
      <TaskQuoteContext.Provider value={quoteReader.context}>
      <section id="studio-conversation-panel" role={entryLayout ? "region" : "tabpanel"} aria-label={entryLayout ? t("Chat") : undefined} aria-labelledby={entryLayout ? undefined : "mobile-conversation-tab"} className={clsx("conversation-pane", entryStyles.pane, entryLayout && entryStyles.entry, mobileSurface !== "conversation" && "mobile-surface-hidden")}>
        <header className={clsx("surface-header conversation-header", entryStyles.header)}>
          {!blankConversation && <h1 title={threadHeading}>{threadHeading}</h1>}
          <div className="header-actions">
            {showJumpToLatest && !origin.targetRun && !returnTo &&
              <button type="button" className={entryStyles.mobileLatest} aria-label={t("Back to latest")} aria-describedby={latestTurn ? "mobile-latest-update" : undefined}
                onClick={jumpToLatest}>{latestTurn && <LatestReplyUpdate key={turnKey} id="mobile-latest-update" turn={latestTurn} zh={locale === "zh"} />}
                <ArrowDown size={15} aria-hidden/>{locale === "zh" ? "最新" : "Latest"}</button>}
            {backToPassage && !returnInComposer ? backToPassage : onBackToResults
              ? <button type="button" className={entryStyles.backToResults} onClick={onBackToResults}>
                <Undo2 size={15} aria-hidden/>{locale === "zh" ? "返回搜索结果" : "Back to search results"}
              </button>
              : passageThreadId && <button type="button" className={entryStyles.findInChat}
                data-find-in-chat aria-label={t("Find in chat")}
                title={t("Find in chat")} aria-haspopup="dialog"
                onClick={event => { event.currentTarget.focus(); onFindInChat("thread"); }}>
                <TextSearch size={16} aria-hidden/>
                <span>{t("Find in chat")}</span>
              </button>}
            {!entryLayout && <button className={clsx("button secondary canvas-toggle", entryStyles.canvasToggle)} aria-controls="studio-canvas-panel" aria-expanded={visibleCanvas} onClick={() => visibleCanvas ? closeCanvas() : openCanvas()}>
              {visibleCanvas ? <PanelRightClose size={14} /> : <PanelRightOpen size={14} />}
              {t(visibleCanvas ? "Close canvas" : "Open canvas")}
            </button>}
          </div>
        </header>

        <div className="conversation-scroll" data-thread-id={passageThreadId ?? undefined} data-awaiting-answer={pendingRequest ? true : undefined} ref={timelineRef} tabIndex={0} role="region" aria-label={t("Conversation history")}
          onKeyDown={event => {
            const target = event.target;
            if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !(target instanceof HTMLElement)) return;
            if (target.isContentEditable || target.closest('input, textarea, select, [role="combobox"]') ||
                document.querySelector('dialog:modal, .citation-preview')) return;
            if (passageReturnLink.current && target.matches(".agent-turn") &&
                target.closest<HTMLElement>(".conversation-turn")?.dataset.runId === quotedTurn?.runId) {
              event.preventDefault();
              passageReturnLink.current.click();
              return;
            }
            if (!origin.targetRun || !target.closest('.conversation-turn[data-source-current="true"], .conversation-turn[data-activity-target]')) return;
            event.preventDefault();
            origin.goBack();
          }}>
          <SentImageEditContext.Provider value={imageAvailable && passageThreadId && !composerBlocked && !activeTask && composerMode === "chat" ? {
            workspaceId: workspace.id,
            threadId: passageThreadId,
            attachDisabledReason: !hasImageModel ? t("The selected model does not support image input") : undefined,
            onAttach: (resource, blob) => {
              if (resource.workspace_id !== workspace.id || viewScopeRef.current.key !== draftKey) return false;
              const issue = attachmentController.adoptReady(resource, blob);
              if (issue) { showToast(attachmentIssueMessage(issue, t)); return false; }
              requestAnimationFrame(() => promptRef.current?.focus());
              return true;
            },
          } : null}>
          <PositionedMessageContext.Provider value={destination?.kind === "message" && destination.speaker === "assistant" && destination.quote ? destination.runId : null}>
          <ReplyActivityContext.Provider value={replyActivity}>
          <BranchNavigationContext.Provider value={passageThreadId ? onBranchCreated : null}>
          <ReplyModelsContext.Provider value={replyModels}>
          <ReplyQuoteContext.Provider value={replyQuoteActions}>
          <ReplyCorrections threadId={passageThreadId} turns={state.turns}
            send={stageEnabled && !mediaPanel && !running && !interrupting && !modelBlockReason ? sendReplyCorrection : null}>
          <SendAnswerUpdate.Provider value={stageEnabled && !mediaPanel && !running && !interrupting && !modelBlockReason ? sendAnswerUpdate : null}>
          <ConversationTimeline history={branchOrigin && passageThreadId && <BranchHistory key={passageThreadId} workspaceId={workspace.id} threadId={passageThreadId} origin={branchOrigin} holdPosition={holdPosition} />}
            documentsByRun={artifactEnabled ? conversationDocuments : undefined}
            onRewriteApplied={refreshCanvas}
            onOpenDocument={openRewriteDocument}
            originRun={origin.focusReply ? undefined : origin.targetRun}
            speechAvailable={mediaAvailable && state.thread?.id === activeThreadId}
            turns={waitingForHistory ? [] : state.stop?.pending ? state.turns.map((turn) => turn.runId === state.stop?.runId ? { ...turn, status: "cancel_requested" as const } : turn) : state.turns}
            workspaceId={workspace.id}
            threadId={passageThreadId}
            activeRunId={state.activeRunId}
            running={running && !session.connectionRecovery}
            busy={approvalBusy}
            canvasApprovals={hasProposal && !taskDestination ? undefined : canvasApprovals}
            canvasQuestions={hasProposal && !taskDestination ? undefined : canvasQuestions}
            onAnswer={onAnswer}
            anchorRef={anchorRef}
            endRef={endRef}
            spacerPx={spacerPx}
            onCopy={copyResponse}
            onReviseQuestion={stageEnabled && !draft.questionRevision && !mediaPanel ? beginQuestionRevision : undefined}
            onDecision={onDecision}
            emptyState={waitingForHistory && state.phase === "error" ? <ConnectionNotice phase="history" onRetry={() => {
              timelineRef.current?.focus({ preventScroll: true });
              void session.refresh();
            }} /> : planConversation ? <ProposalSummary proposal={proposal} onOpen={openTaskCanvas} /> : taskSession.task ? <div className="task-conversation-start">
              <div className="user-turn"><div className="user-message"><small>{locale === "zh" ? "任务目标" : "Task goal"}</small><p>{taskSession.task.goal}</p></div></div>
              {inlineTaskStatus}
            </div> : waitingForHistory || state.phase === "loading" ? <div className="panel-loading" role="status"><span className="micro-loader" />{locale === "zh" ? "正在打开对话…" : "Opening conversation…"}</div>
              : planLanding && draftReturn ? draftReturn : entryLayout || branchOrigin ? false : welcome}
          />
          <ReplySelectionShortcut turns={state.turns} timelineRef={timelineRef} />
          </SendAnswerUpdate.Provider>
          </ReplyCorrections>
          </ReplyQuoteContext.Provider>
          </ReplyModelsContext.Provider>
          </BranchNavigationContext.Provider>
          </ReplyActivityContext.Provider>
          </PositionedMessageContext.Provider>
          </SentImageEditContext.Provider>
        </div>

        <div className="composer-wrap">
          {entryLayout && welcome}
          {unavailable && !taskRoute && <p role="status" className="question-location-note">
            {locale === "zh" ? "无法继续查看这个任务，任务可能已移除或访问权限已变更。" : "The task was removed or your access changed."}
          </p>}
          {session.connectionRecovery && !waitingForHistory && session.connectionRecovery.runId === state.activeRunId &&
            <ConnectionNotice phase={session.connectionRecovery.phase} onRetry={() => {
              timelineRef.current?.focus({ preventScroll: true });
              session.reconnect();
            }} />}
          {linkedId && !taskDestination && (linkedSession.state.phase === "error" ||
            linkedSession.state.phase === "ready" ||
            (taskSession.task?.id === linkedId && taskSession.state.phase === "ready")) &&
            <p role="status" className="question-location-note">{destination?.kind === "approval"
              ? (locale === "zh" ? "找不到这条任务操作确认记录。" : "This task approval could not be found.")
              : (locale === "zh" ? "找不到这条任务提问记录。" : "This task question could not be found.")}</p>}
          {destination && destination.kind !== "task" && !linkedId && !taskDestination && dismissedLocation !== destination && (destination.kind === "message" || !taskHydrating) && <StudioLocationLanding key={JSON.stringify([workspace.id, destination.kind === "message" ? { ...destination, branchVisit: undefined } : destination])}
            destination={destination} rawText={quoteText} ready={passageThreadId === destination.threadId && state.phase !== "loading" && state.phase !== "error"}
            history={timelineRef} holdPosition={holdPosition} showConversation={showConversation} zh={locale === "zh"} />}
          {canStop && state.stop?.error && <p className="run-stop-error" role="alert">{t(state.stop.error === "Connection lost while stopping. Retry to check the result." ? "Connection lost while stopping. Retry to check the result." : "Stop is not confirmed. Try again.")}</p>}
          {origin.fromActivity ? <button type="button" className="jump-to-latest visible citation-return" aria-keyshortcuts="Escape" onClick={origin.goBack}>
            <Undo2 size={14} aria-hidden />{locale === "zh" ? "返回执行过程" : "Back to activity"}
          </button> : passageOrigin ? null : returnTo && "speaker" in returnTo ? <Link className="jump-to-latest visible citation-return"
            href={messageReturnHref(returnTo)} scroll={false}><Undo2 size={14} aria-hidden/>{returnTo.speaker === "user"
              ? (locale === "zh" ? "返回提问" : "Back to question")
              : fromOriginalReply ? (locale === "zh" ? "返回原回答" : "Back to original reply")
              : (locale === "zh" ? "返回引用处" : "Back to citation")}</Link> : branchVisit ? <Link className="jump-to-latest visible branch-return" scroll={false}
            href={`/studio?thread=${encodeURIComponent(branchVisit.branchId)}`} onNavigate={() => returnToBranch(branchVisit)}>
            <Undo2 size={14} aria-hidden/>{locale === "zh" ? "返回分支对话" : "Back to branch"}
          </Link> : origin.targetRun ? <button type="button" className="jump-to-latest visible citation-return" aria-keyshortcuts="Escape" onClick={origin.goBack}>
            <Undo2 size={14} aria-hidden="true"/>{locale === "zh" ? "返回刚才的位置" : "Back to previous position"}
          </button> : <button
            type="button"
            className={clsx("jump-to-latest", entryStyles.desktopLatest, showJumpToLatest && "visible")}
            aria-label={t("Back to latest")}
            aria-describedby={showJumpToLatest && latestTurn ? "desktop-latest-update" : undefined}
            aria-hidden={!showJumpToLatest}
            tabIndex={showJumpToLatest ? 0 : -1}
            disabled={!showJumpToLatest}
            onClick={jumpToLatest}
          >{showJumpToLatest && latestTurn && <LatestReplyUpdate key={turnKey} id="desktop-latest-update" turn={latestTurn} zh={locale === "zh"} />}
            <ArrowDown size={14} aria-hidden="true" />{t("Back to latest")}</button>}
          {state.turns.length > 0 && inlineTaskStatus}
          {!planLanding && draftReturn}
          {planComposer ? <ProposalComposer proposal={proposal} model={planModel} onOpen={openTaskCanvas}
            busy={confirmingPlan} onChat={() => setComposerMode("chat")} /> : <>
          <div className={clsx("composer studio-composer", pendingRequest && "awaiting-answer", composerFocused && "focused", running && "running", activeTask && "task-guidance", dragActive && "drag-active")} onKeyDown={event => {
            if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !afterReply.queued) return;
            event.preventDefault();
            event.stopPropagation();
            afterReply.cancel();
            promptRef.current?.focus({ preventScroll: true });
          }} onDragEnter={handleDragEnter} onDragOver={(event) => { if (!composerBlocked && event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDragLeave={handleDragLeave} onDrop={handleDrop}>
            {liveVoiceAvailable && mediaPanel?.type === "live" && mediaPanel.origin.key === draftKey && <LiveVoicePanel
              ensureThread={session.ensureThread}
              onPark={(excerpt, excluded) => composerDrafts.parkVoice(mediaPanel.origin.key, excerpt, excluded)}
              onClose={(parked) => {
                setMediaPanel(current => current === mediaPanel ? null : current);
                if (parked) requestAnimationFrame(() => {
                  if (viewScopeRef.current === mediaPanel.origin) voiceReviewEntry.current?.focus({ preventScroll: true });
                });
              }}
              onAttachSource={(excerpt) => {
                if (mediaPanel.origin !== viewScopeRef.current || mediaPanel.origin.key !== draftKey) {
                  return locale === "zh" ? "当前对话已切换。" : "The conversation has changed.";
                }
                const error = attachVoiceSource(excerpt);
                if (error) return error;
                requestAnimationFrame(() => promptRef.current?.focus());
                return null;
              }}
              onAddTranscript={(text) => {
                composerDrafts.writeText(mediaPanel.origin.key, (current) => appendComposerInstruction(current, text));
                requestAnimationFrame(() => promptRef.current?.focus());
              }}
            />}
            {mediaAvailable && !composerBlocked && !activeTask && mediaPanel?.type === "voice" && mediaPanel.origin.key === draftKey && <VoicePanel key={`voice:${draftKey}`} file={draft.voice} onFileChange={(file) => composerDrafts.setVoice(draftKey, file)}
              onRecordingComplete={(file, previous) => {
                const origin = mediaPanel.origin.key;
                if (composerDrafts.read(origin).voice === previous) composerDrafts.setVoice(origin, file);
              }}
              onClose={() => { setMediaPanel(null); mediaTrigger.current?.focus(); }} onTranscript={(text) => {
              const current = composerDrafts.read(draftKey);
              if (!draft.voice || current.voice !== draft.voice) return;
              composerDrafts.applyTranscript(draftKey, draft.voice, appendComposerInstruction(current.text, text));
              setMediaPanel(null);
              promptRef.current?.focus();
            }} />}
            {imageAvailable && !composerBlocked && !activeTask && mediaPanel?.type === "image" && mediaPanel.origin.key === draftKey && <ImageGenerationPanel key={imageKey} scopeKey={imageKey}
              onClose={() => { flushSync(() => setMediaPanel(null)); mediaTrigger.current?.focus(); }}
              attachDisabledReason={!hasImageModel ? t("The selected model does not support image input") : undefined}
              onAttach={(resource, blob) => {
                if (resource.workspace_id !== workspace.id || mediaPanel.origin !== viewScopeRef.current) return false;
                const issue = attachmentController.adoptReady(resource, blob);
                if (issue) { showToast(attachmentIssueMessage(issue, t)); return false; }
                flushSync(() => setMediaPanel(null));
                promptRef.current?.focus();
                return true;
              }} />}
            {attachmentController.items.length > 0 && <div className="composer-upload-row">
              <ComposerAttachmentTray items={attachmentController.items} onRetry={attachmentController.retry} onRemove={attachmentController.remove} />
              {!activeTask && composerMode === "chat" && <ComposerAttachmentActions
                hasDocuments={attachmentController.readyResources.some((file) => file.kind === "document")}
                canTranscribeImages={Boolean(selectedModel?.input_modalities.includes("image")) && attachmentController.readyResources.some((file) => file.kind === "image")}
                disabled={composerBlocked || Boolean(attachmentBlockReason)}
                onChoose={(instruction) => {
                  setPrompt((draft) => appendComposerInstruction(draft, instruction));
                  promptRef.current?.focus();
                }} />}
            </div>}
            {draft.voiceReviews.length > 0 && <ParkedVoiceReview key={`transcript:${draftKey}`} reviews={draft.voiceReviews}
              triggerRef={voiceReviewEntry} disabled={composerBlocked || Boolean(activeTask) || composerMode !== "chat"}
              onCorrection={(id, position, correction) => composerDrafts.correctVoiceTurn(draftKey, id, position, correction)}
              onToggleHighlight={(id, position) => composerDrafts.toggleVoiceHighlight(draftKey, id, position)}
              onSelection={(id, excluded) => composerDrafts.setVoiceSelection(draftKey, id, excluded)}
              onDiscard={(id) => composerDrafts.consumeVoiceReview(draftKey, id)}
              onAdd={(id, text) => composerDrafts.consumeVoiceReview(draftKey, id, current => appendComposerInstruction(current, text))}
              onAttach={(id, excerpt) => {
                if (!composerDrafts.read(draftKey).voiceReviews.some(review => review.id === id)) {
                  return locale === "zh" ? "这次转写已移除。" : "This transcript was removed.";
                }
                const error = attachVoiceSource(excerpt);
                if (!error) composerDrafts.consumeVoiceReview(draftKey, id);
                return error;
              }} />}
            {draft.messages.length > 0 && <DraftExcerpts items={draft.messages} draftKey={draftKey} disabled={composerBlocked}
              pairedRevision={pairedRevisionId(passageThreadId, draftMessagePointers,
                id => {
                  const source = state.turns.find(turn => turn.runId === id);
                  return source?.replyCorrectionRunId ?? source?.questionRevision?.runId;
                })
                ?? pairedAnswerId(passageThreadId, draftMessagePointers, answerHistory)} />}
            {draft.citations.length > 0 && <CitationDraft key={`citations:${draftKey}`} draftKey={draftKey} threadId={passageThreadId} items={draft.citations}
              disabled={composerBlocked} />}
            {draft.passagePointer && <ComposerPassage key={JSON.stringify([draftKey, draft.passagePointer])}
              draftKey={draftKey} threadId={passageThreadId} pointer={draft.passagePointer} passage={draft.passage}
              disabled={composerBlocked} onRemove={() => {
                if (draft.passagePointer) composerDrafts.removePassage(draftKey, draft.passagePointer);
                promptRef.current?.focus();
              }} />}
            {selectedReference && <ComposerArtifactReference reference={selectedReference} disabled={composerBlocked} onRemove={() => { setDocumentReference(null); setDocumentReferenceError(null); }} />}
            {selectedReference && documentReferenceError && <p className="composer-inline-notice" role="alert">{referenceCopy(documentReferenceError)}</p>}
            <ComposerContextNotice key={`sources:${draftKey}`} sources={draft.missingPointers} issues={sourceRecovery.issues}
              onOpenDocument={openRewriteDocument}
              onRetry={sourceRecovery.retry} onDismiss={() => composerDrafts.dismissMissing(draftKey)}
              onUseUpdated={(source, reference) => composerDrafts.replaceMissingReference(draftKey, source, reference)} />
            {draft.memoryOnly && (prompt || draft.passagePointer || hasCitations) && <p className="composer-inline-notice" role="status">{draft.passagePointer || hasCitations
              ? (locale === "zh" ? "浏览器暂时无法保存草稿。刷新前请记下引用出处和问题。" : "Your browser can’t save this draft. Keep a copy of the source and question before refreshing.")
              : (locale === "zh" ? "浏览器暂时无法保存草稿，请在刷新前复制文字。" : "Your browser can’t save this draft. Copy the text before refreshing.")}</p>}
            {pendingRequest && <div className="question-entry">
              {pendingApproval ? <ShieldCheck size={15} aria-hidden /> : <MessageCircleQuestion size={15} aria-hidden />}
              <span id="studio-pending-request" role="status">{pendingApproval
                ? (locale === "zh" ? "有操作等你确认" : "An action needs your review") : t("Waiting for your answer")}</span>
              {returnInComposer ? backToPassage : <button type="button" onClick={goToPendingRequest}>{requestAction}<ArrowUpRight size={13} aria-hidden /></button>}
            </div>}
            {draft.questionRevision && <QuestionRevisionDraft source={draft.questionRevision}
              keepsMaterial={Boolean(draft.webSource || draft.passagePointer || selectedReference || attachmentController.items.length
                || draft.voice || draft.voiceReviews.length || draft.missingPointers.length)}
              hadFiles={Boolean(revisionOrigin?.attachments.length)}
              disabled={state.phase === "submitting"} onCancel={() => {
                composerDrafts.cancelQuestionRevision(draftKey);
                promptRef.current?.focus({ preventScroll: true });
              }}>
              {revisionOrigin && <QuestionRevisionSources key={revisionOrigin.id} turn={revisionOrigin} threadId={passageThreadId}
                draftKey={draftKey} disabled={composerBlocked} />}
              {unavailableRevision?.key === draftKey && unavailableRevision.runId === draft.questionRevision.runId &&
                <div className={entryStyles.revisionRecovery}>
                  <span role="status">{locale === "zh" ? "原提问暂时无法关联，草稿已保留。" : "The original question can’t be linked. Your draft is saved."}</span>
                  <button type="button" disabled={sendDisabled} onClick={() => void submit(prompt, true)}>
                    {locale === "zh" ? "作为新消息发送" : "Send as a new message"}
                  </button>
                </div>}
            </QuestionRevisionDraft>}
            {draft.webSource && <ComposerWebSource key={`web-source:${draftKey}`} source={draft.webSource} available={webAllowed}
              disabled={interrupting} zh={locale === "zh"} onChange={source => composerDrafts.setWebSource(draftKey, source)}
              onDone={() => promptRef.current?.focus({ preventScroll: true })} />}
            <FollowupInterrupt canSend={canInterrupt && !mediaPanel} busy={interrupting} zh={locale === "zh"}
              queued={afterReply.queued} onQueue={afterReply.queue} onCancelQueue={afterReply.cancel}
              onInterrupt={() => void stopAndSend()} />
            {pendingFollowup && state.phase !== "submitting" && <p className="composer-inline-notice" role="status">
              {locale === "zh" ? "正在确认这条消息是否已发送…" : "Checking whether this message was sent…"}
            </p>}
            {!activeTask && conversationModel.failed ? <div className="composer-image-recovery">
              <span role="status">{locale === "zh" ? "未能确认这段对话使用的模型。" : "Couldn’t verify the model for this conversation."}</span>
              <button type="button" onClick={conversationModel.retry}>{t("Reload models")}</button>
            </div> : showImageRecovery ? <div className="composer-image-recovery">
              <ScanEye size={16} aria-hidden />
              <span role="status">{imageModelNotice}</span>
              {hasImageModel && <button type="button" disabled={composerBlocked} aria-haspopup="dialog"
                onClick={() => modelListRef.current?.openImageModels()}>{t("Choose an image model")}<ArrowUpRight size={13} aria-hidden /></button>}
              {!hasImageModel && providerCatalogError && onReloadModels && <button type="button" onClick={onReloadModels}>{t("Reload models")}</button>}
            </div> : composerNotice && <div className="composer-inline-notice" role="status">{composerNotice}</div>}
            {!activeTask && composerMode === "plan" && <button type="button" className="composer-plan-chip" disabled={composerBlocked}
              aria-label={locale === "zh" ? "退出计划模式" : "Exit plan mode"}
              onClick={() => { setComposerMode("chat"); promptRef.current?.focus(); }}>
              <ListChecks size={14} aria-hidden/><span>{locale === "zh" ? "计划" : "Plan"}</span><X size={12} aria-hidden/>
            </button>}
            {draft.guidanceTarget && <GuidanceAddress key={draft.guidanceTarget.stepId}
              title={recipient?.step.title} loading={taskHydrating || waitingForHistory}
              disabled={Boolean(taskSession.state.pendingCommands.length)} onClear={() => chooseGuidanceStep(null)} />}
            <div className="composer-footer composer-line">
              <div className="composer-tools">
                <MediaComposerMenu
                  contentAvailable={!activeTask && !composerBlocked && !interrupting}
                  onSavedPassages={messageStageEnabled ? () => onFindInChat("saved", true) : undefined}
                  plan={composerMode === "plan"} planBlocked={Boolean(draft.questionRevision || draft.webSource || attachmentController.items.length || selectedReference || hasUnresolvedRewrite || draft.passagePointer || hasCitations)}
                  onWebSearch={!activeTask && !interrupting && (!composerBlocked || writingDuringReply) ? editWebQuery : undefined}
                  contextDescription={locale === "zh" ? `${contextSkillCount} 个技能 · ${contextRuleCount} 条规则` : `${contextSkillCount} skills · ${contextRuleCount} rules`}
                  onContext={openContextLedger}
                  extensions={extensionBlocks.filter(({ block }) => block.type === "form").map(({ key, extensionName, block }) => ({
                    key, label: block.title, description: extensionName,
                  }))}
                  onExtension={openExtensionForm}
                  onPlan={() => { setComposerMode(composerMode === "plan" ? "chat" : "plan"); promptRef.current?.focus(); }}
                  voiceAvailable={mediaAvailable} imageAvailable={imageAvailable && composerMode === "chat"} imageTitle={imageTitle} imagePhase={imagePhase}
                  trigger={mediaTrigger} onAttach={() => attachmentInputRef.current?.click()}
                  onVoice={() => setMediaPanel({ type: "voice", origin: viewScopeRef.current })}
                  onCreateImage={() => setMediaPanel({ type: "image", origin: viewScopeRef.current })} />
                <input ref={attachmentInputRef} hidden type="file" accept={ATTACHMENT_ACCEPT} multiple disabled={composerBlocked || Boolean(activeTask)} onChange={(event) => addFiles(event.target.files)} />
              </div>
              <MessageComposerInput key={draftKey} draftKey={draftKey} inputRef={promptRef} onText={setPrompt} onCompositionStart={afterReply.cancel} onExpand={afterReply.cancel} rows={1} aria-describedby={pendingRequest ? "studio-pending-request" : undefined} value={prompt} aria-label={locale === "zh" ? "消息输入" : "Message input"} onFocus={() => setComposerFocused(true)} onBlur={() => setComposerFocused(false)} onPaste={(event) => { const files = Array.from(event.clipboardData.files); if (files.length > 0) { event.preventDefault(); addFiles(files); } }} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); if (pendingRequest) goToPendingRequest(); else void submit(); } }} placeholder={pendingRequest || writingDuringReply ? (locale === "zh" ? "在这里起草下一条消息…" : "Draft your next message here…") : recipient ? (locale === "zh" ? "补充这一步的要求…" : "Add guidance for this step…") : activeTask ? (locale === "zh" ? "补充后续要求…" : "Guide the next step or retry…") : composerMode === "plan" ? (locale === "zh" ? "描述目标，先生成计划再执行…" : "Describe a goal. Review a plan before it runs…") : hasCitations ? (locale === "zh" ? "想就这些来源问什么？" : "What would you like to ask about these sources?") : draft.passagePointer ? (locale === "zh" ? "想了解这段原文的什么内容？" : "What would you like to know about this passage?") : branchOrigin && !state.turns.length ? (locale === "zh" ? "从这条回复接着聊…" : "Continue from this reply…") : (locale === "zh" ? "输入消息…" : "Message Alcuin…")} />
              <div className="composer-send-group">
                {taskCanAcceptGuidance && !draft.questionRevision && (destinations.length || draft.guidanceTarget)
                  ? <GuidancePicker key={taskId} destinations={destinations} disabled={composerBlocked}
                    selectedId={recipient?.step.id ?? (staleRecipient ? "" : null)} onChoose={chooseGuidanceStep} />
                  : <ComposerSettings modelLabel={composerModelLabel} models={modelProfiles}
                  modelListRef={modelListRef} requiresImage={hasImageAttachment}
                  defaultModel={defaultModelKey} model={displayedModelValue} effort={displayedReasoningValue}
                  catalogError={providerCatalogError} disabled={composerBlocked || Boolean(activeTask)}
                  onModel={changeModel} onEffort={changeEffort}
                />}
                {liveVoiceAvailable && !activeTask && composerMode === "chat" && !canStop && <button type="button" className="live-voice-launch"
                  aria-label={locale === "zh" ? "实时语音对话" : "Live voice"} title={locale === "zh" ? "实时语音对话" : "Live voice"}
                  aria-haspopup="dialog" aria-expanded={mediaPanel?.type === "live"} disabled={composerBlocked}
                  onClick={() => setMediaPanel({ type: "live", origin: viewScopeRef.current })}><AudioLines size={18} aria-hidden="true" /></button>}
                {canStop ? <button type="button" className="send-button stop-button" aria-label={t(stopping ? "Stopping…" : state.stop?.error ? "Retry stop" : "Stop generation")} aria-busy={stopping} disabled={stopping || interrupting} onClick={() => { afterReply.cancel(); void session.stop(); }}>{stopping ? <span className="send-spinner" /> : <Square size={13} fill="currentColor" />}</button> : <button className="send-button" aria-label={draft.missingSources.length ? sendButtonLabel : sendBlockReason ?? sendButtonLabel} aria-busy={restoringChat} disabled={sendDisabled || interrupting} onClick={() => void submit()}>{restoringChat || planning || confirmingPlan || (activeTask && taskSession.busy) || (!activeTask && running) ? <span className="send-spinner" /> : composerMode === "plan" ? <ListChecks size={17} /> : <ArrowUp size={17} />}</button>}</div>
            </div>
            {dragActive && <div className="composer-drop-overlay"><Paperclip size={18} /><span>{t("Drop files to attach")}</span></div>}
          </div>
          <p className="composer-hint">{pendingApproval ? (locale === "zh" ? "Enter 查看待确认操作" : "Enter to review the action") : pendingQuestion ? (locale === "zh" ? "Enter 前往回答" : "Enter to go to the question") : afterReply.queued ? (locale === "zh" ? "Esc 取消自动发送，保留草稿" : "Esc to cancel auto-send and keep your draft") : (writingDuringReply || interrupting) ? (locale === "zh" ? "回复结束后可发送下一条消息" : "Send your next message when this reply finishes") : composerMode === "plan" && !activeTask ? (locale === "zh" ? "生成计划不会执行操作；确认后才开始。" : "Planning takes no action. You decide when to start.") : (locale === "zh" ? "Enter 发送 · Shift + Enter 换行" : "Enter to send · Shift + Enter for a new line")}</p>
          {entryLayout && <ConversationStarters active={composerMode === "chat" && !draft.webSource && !prompt.trim() && !attachmentController.items.length}
            resumeChat={resumeChat} prompts={assistantName ? agent.definition.starter_prompts : []}
            onReadFile={() => attachmentInputRef.current?.click()} onSearch={editWebQuery}
            disabled={composerBlocked} onSelect={(value, plan) => {
              if (plan) setComposerMode("plan");
              setPrompt(value);
              promptRef.current?.focus();
            }} />}
          </>}
        </div>
      </section>
      </TaskQuoteContext.Provider>

      <aside id="studio-canvas-panel" role="tabpanel" aria-labelledby="mobile-canvas-tab" aria-hidden={!visibleCanvas} inert={!visibleCanvas ? true : undefined} className={clsx("context-canvas", mobileSurface !== "canvas" && "mobile-surface-hidden")}>
        {quoteReader.active && <ReplyQuoteContext.Provider value={readerQuoteActions}>
          <TaskQuoteReader key={quoteReader.active.id} visit={quoteReader.active}
            currentTask={taskSession.task} onBack={() => { quoteReader.close(); showConversation(); }} />
        </ReplyQuoteContext.Provider>}
        <header className="canvas-header">
          <div className="canvas-tabs" role="tablist" aria-label={t("Canvas")}>
            <button id="canvas-tab-artifact" role="tab" aria-controls="canvas-panel-artifact" aria-selected={canvasTab === "artifact"} className={clsx(canvasTab === "artifact" && "active")} onClick={() => selectCanvasTab("artifact")} title={t("Artifact")}><FileText aria-hidden size={17} /><span className="canvas-tab-label">{t("Artifact")}</span></button>
            {(taskRoute || taskSession.task || hasProposal) && <button id="canvas-tab-task" role="tab" aria-controls="canvas-panel-task" aria-selected={canvasTab === "task"} className={clsx(canvasTab === "task" && "active")} onClick={() => selectCanvasTab("task")} title={locale === "zh" ? "任务" : "Task"}><ListChecks aria-hidden size={17} /><span className="canvas-tab-label">{locale === "zh" ? "任务" : "Task"}</span> {!locatingTask && (!hasProposal || taskDestination) && <span>{canvasSession.state.projection.progress.completed}/{canvasSession.state.projection.progress.total}</span>}</button>}
            {hasActivity && <button id="canvas-tab-trace" role="tab" aria-controls="canvas-panel-trace" aria-selected={canvasTab === "trace"} className={clsx(canvasTab === "trace" && "active")} onClick={() => selectCanvasTab("trace")} title={locale === "zh" ? "执行过程" : "Activity"}><History aria-hidden size={17} /><span className="canvas-tab-label">{locale === "zh" ? "执行过程" : "Activity"}</span></button>}
            {extensionBlocks.length > 0 && <button id="canvas-tab-extensions" role="tab" aria-controls="canvas-panel-extensions" aria-selected={canvasTab === "extensions"} className={clsx(canvasTab === "extensions" && "active")} onClick={() => selectCanvasTab("extensions")} title={locale === "zh" ? "扩展" : "Extensions"}><Blocks aria-hidden size={17} /><span className="canvas-tab-label">{locale === "zh" ? "扩展" : "Extensions"}</span></button>}
            <button id="canvas-tab-context" role="tab" aria-controls="canvas-panel-context" aria-selected={canvasTab === "context"} className={clsx(canvasTab === "context" && "active")} onClick={() => selectCanvasTab("context")} title={t("Context")}><Layers aria-hidden size={17} /><span className="canvas-tab-label">{t("Context")}</span></button>
          </div>
          <div className="canvas-actions"><button className="icon-button quiet canvas-close" title={t("Close canvas")} aria-label={t("Close canvas")} onClick={closeCanvas}><PanelRightClose size={14} /></button></div>
        </header>
        <div className="canvas-content">
          <div ref={artifactPanelRef} tabIndex={-1} id="canvas-panel-artifact" role="tabpanel" aria-labelledby="canvas-tab-artifact" aria-hidden={canvasTab !== "artifact"} className={clsx("canvas-panel", canvasTab === "artifact" && "active")}>
            <ArtifactCanvas onResourcesChange={setCanvasResources} onRewriteLookup={setLocatingRewrite} workspaceId={workspace.id} citationReturnRef={citationReturnRef} key={state.thread?.id ?? activeThreadId ?? "new-thread"} enabled={artifactEnabled || taskReader.hasOrigin} readingTaskDocument={backToTask} threadId={state.thread?.id ?? activeThreadId} refreshKey={JSON.stringify([taskArtifactRefreshKey(taskSession.task, state.thread?.id ?? activeThreadId), referenceRefresh])} eventArtifacts={eventArtifacts} citationEvents={artifactCitationEvents} activeRunId={state.activeRunId} running={running && artifactBelongsToLatestTurn && artifactEvent?.payload.streaming !== false} onNotify={showToast} onUseInConversation={useDocumentInConversation} canUseInConversation={!composerBlocked && !activeTask && composerMode === "chat" && state.thread?.id === activeThreadId} />
          </div>
          {(taskRoute || taskSession.task || hasProposal) && <div id="canvas-panel-task" role="tabpanel" aria-labelledby="canvas-tab-task" aria-hidden={canvasTab !== "task"} className={clsx("canvas-panel", "task-canvas-panel", canvasTab === "task" && "active")}>
            <ReplyQuoteContext.Provider value={taskQuoteActions}>
              {missingTask ? <div className="task-canvas-error" role="status">
                <span>{locale === "zh" ? "在这段对话中找不到该任务，或你已无权查看。" : "This task could not be found in this conversation or is no longer accessible."}</span>
                {linkedId && <button type="button" onClick={() => void (unavailable ? taskSession : linkedSession).refresh()}>{locale === "zh" ? "重试" : "Retry"}</button>}
              </div> : locatingTask ? <div className="panel-loading" role="status">
                <span className="micro-loader" />{locale === "zh" ? "正在打开任务…" : "Opening task…"}
              </div> : hasProposal && !taskDestination ? <TaskProposalPanel proposal={proposal} confirming={confirmingPlan}
                confirmDisabled={confirmationBlocked} onConfirm={() => void confirmPlan()}
                onPark={parkPlan} onClose={() => { proposal.cancel(); closeCanvas(); }} /> : <TaskCanvas
                key={canvasSession.task?.id}
                onShowCurrent={linkedTask && taskId ? () => onShowCurrentTask(taskId) : undefined}
                session={canvasSession.state}
                landing={taskLanding}
                onOpenArtifact={taskReader.open}
                openingArtifactId={taskReader.openingId}
                approvalBusy={canvasSession.decidingApproval}
                onDecision={canvasSession.decideApproval}
                onAnswer={canvasSession.answerClarification}
                onGuideStep={taskCanAcceptGuidance && !composerBlocked && !draft.questionRevision &&
                  activeTask?.id === canvasSession.task?.id ? chooseGuidanceStep : undefined}
                onRestoreGuidance={taskCanAcceptGuidance && activeTask?.id === canvasSession.task?.id
                  && passageThreadId === activeTask?.thread_id ? restoreGuidance : undefined}
                onWithdraw={(id) => { void canvasSession.withdrawGuidance(id).catch(() => {
                  // The scoped session refreshes the task and displays the error inline.
                }); }}
                onSelectStep={canvasSession.selectStep}
                onBeginPlanEdit={canvasSession.beginPlanEdit}
                onPlanDraftChange={canvasSession.changePlanDraft}
                onSavePlan={() => { void canvasSession.savePlan().catch((error) => showToast(error instanceof Error ? error.message : (locale === "zh" ? "保存任务计划失败" : "Unable to save Task plan"))); }}
                onCancelPlanEdit={canvasSession.cancelPlanEdit}
                onCommand={(command, stepId) => { void canvasSession.sendCommand(command, stepId).catch(error => showToast(error instanceof Error ? error.message : (locale === "zh" ? "任务操作失败" : "Task action failed"))); }}
                onDismissError={canvasSession.clearError}
              />}
            </ReplyQuoteContext.Provider>
          </div>}
          {hasActivity && <div id="canvas-panel-trace" role="tabpanel" aria-labelledby="canvas-tab-trace" aria-hidden={canvasTab !== "trace"} className={clsx("canvas-panel", canvasTab === "trace" && "active")}>
            {canvasOpen && canvasTab === "trace" && passageThreadId &&
              <ReplyModelsContext.Provider value={replyModels}>
              <ReplyQuoteContext.Provider value={readerQuoteActions}>
              <ConversationActivity
              key={draftKey} workspaceId={workspace.id} threadId={passageThreadId} turns={state.turns}
              selectedRunId={activityRun} onSelect={runId => { origin.clearActivityVisit(); setActivityRun(runId); }}
              waiting={waitingTurn?.runId && pendingRequest ? { runId: waitingTurn.runId, label: requestAction } : undefined}
              onShowInChat={(runId, anchor) => {
                origin.showReply(runId, anchor);
                if (runId === waitingTurn?.runId && pendingRequest) requestAnimationFrame(goToPendingRequest);
              }} />
              </ReplyQuoteContext.Provider>
              </ReplyModelsContext.Provider>}
          </div>}
          {extensionBlocks.length > 0 && <div id="canvas-panel-extensions" role="tabpanel" aria-labelledby="canvas-tab-extensions" aria-hidden={canvasTab !== "extensions"} className={clsx("canvas-panel", canvasTab === "extensions" && "active")}>
            <ExtensionUIBlocks blocks={extensionBlocks} events={activeEvents} context={hostContext} busy={blocked} onSubmit={submitExtensionAction} />
          </div>}
          <div id="canvas-panel-context" role="tabpanel" aria-labelledby="canvas-tab-context" aria-hidden={canvasTab !== "context"} className={clsx("canvas-panel", canvasTab === "context" && "active")}>
            <ContextLedger agent={agent} threadId={state.thread?.id ?? null} skills={skills} rules={rules} catalogError={customizationError} assembly={session.contextAssembly} />
          </div>
        </div>
        {(canReturnToComparison || backToTask) && <footer className="canvas-footer" data-review-return>
          {canReturnToComparison
            ? <button type="button" className="canvas-return-comparison" onClick={returnToComparison}><Undo2 size={15} aria-hidden />{locale === "zh" ? "返回修改对照" : "Back to comparison"}</button>
            : <button type="button" className="canvas-return-comparison" onClick={taskReader.back}><Undo2 size={15} aria-hidden />{locale === "zh" ? "返回任务" : "Back to task"}</button>}
          {canReturnToComparison && locatingRewrite && <span role="status" className="canvas-locating-passage">
            {locale === "zh" ? "正在定位改写处…" : "Finding the passage…"}
          </span>}
        </footer>}
      </aside>
      {toast && (!toast.runId || toast.runId === latestTurn?.runId) && (toast.message !== loadingNotice || restoringChat) &&
        <Toast message={toast.message} />}
    </div>
    </PassageFollowupContext.Provider></CitationFollowupContext.Provider></CitationNavigationContext.Provider></CitationThreadContext.Provider>
    </AnswerHistoryContext.Provider>
    </CorrectionHistoryContext.Provider>
  );
}

function attachmentIssueMessage(issue: AttachmentValidationIssue, t: ReturnType<typeof useI18n>["t"]): string {
  if (issue === "unsupported_type") return t("Use PNG, JPEG, WebP, TXT, MD, PDF, or DOCX files");
  if (issue === "too_large") return t("Images may be up to 5 MiB and documents up to 8 MiB");
  if (issue === "too_many") return t("Attach up to 4 files per message");
  return t("Attachments may total up to 20 MiB per message");
}

function ContextLedger({
  agent,
  threadId,
  skills,
  rules,
  catalogError,
  assembly,
}: {
  agent: StudioAssistant;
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
