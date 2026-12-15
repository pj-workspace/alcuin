import type {
  Agent,
  AgentVersion,
  ArtifactResource,
  ArtifactReferenceInput,
  AttachmentPassage,
  AttachmentPassageMessagePart,
  AttachmentPassagePointer,
  AttachmentResource,
  AttachmentSourcePage,
  BootstrapPayload,
  CitationOrigin,
  CitationPassage,
  CitationReferenceMessagePart,
  CitationReferencePointer,
  ContextAssembly,
  CreateRulePayload,
  CreateSkillPayload,
  ExecutionEvent,
  Extension,
  ExtensionInspection,
  KnowledgeDocument,
  KnowledgeSource,
  MessageSearchHit,
  MessageReferenceContext,
  MessageReferencePart,
  MessageCorrections,
  MessageReferencePointer,
  ReplyCorrectionInput,
  PendingRequestIndex,
  PendingRequestItem,
  PendingRequestPreview,
  PluginInspection,
  PluginInstallResult,
  Rule,
  Run,
  SavedPassage,
  SavedPassagePage,
  Skill,
  Task,
  TaskActivityPage,
  TaskActivityScope,
  TaskCommand,
  TaskCreate,
  TaskEvent,
  TaskPlanUpdate,
  TaskPlanProposal,
  TaskPlanProposalRequest,
  TaskReportReceipt,
  TaskReportRequest,
  Thread,
  ThreadBranchMessage,
  ThreadBranchRequest,
  ThreadConfiguration,
  ThreadDetail,
  ThreadMessage,
  ThreadReply,
  UpdateArtifactPayload,
  WorkspacePreferences,
} from "@alcuin/contracts";
import { SseProtocolError, streamJsonSse } from "@alcuin/sse-client";

export class AlcuinApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(message: string, status: number, detail: unknown) {
    super(message);
    this.name = "AlcuinApiError";
    this.status = status;
    this.detail = detail;
  }
}

export type { MessageSearchHit } from "@alcuin/contracts";
export { SseHttpError } from "@alcuin/sse-client";

export interface AlcuinClientOptions {
  baseUrl: string;
  workspaceId: string;
  fetch?: typeof fetch;
}

export interface ListThreadMessagesOptions {
  signal?: AbortSignal;
  /** Return only messages after this Thread-local sequence. */
  after?: number;
  limit?: number;
}

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ProviderModelProfile {
  id: string;
  label: string;
  tier: "flash" | "vision" | "pro" | "standard" | (string & {});
  input_modalities: string[];
  reasoning_efforts: ReasoningEffort[];
  default_reasoning_effort?: ReasoningEffort;
}

export interface ProviderStatus {
  realtime_voice?: boolean;
  image_generation?: boolean;
  id: string;
  configured: boolean;
  base_url: string | null;
  default_model: string;
  protocol: string;
  input_modalities: string[];
  models: ProviderModelProfile[];
}

export interface CreateRunOptions {
  /** Only these user-selected keywords go to the public lookup for this turn. */
  webQuery?: string;
  /** Send only if this is still the thread's most recent, settled reply. */
  followupToRunId?: string;
  /** Require a successful predecessor. Submit only after the reply has finished. */
  followupDelivery?: "after_reply";
  revisesRunId?: string;
  /** Correct selected assistant wording in a separate turn. Input contains the user's instruction. */
  correctsReply?: ReplyCorrectionInput;
  /** Replace the answer to a recorded clarification for future context in this thread. */
  updatesAnswer?: CitationReferencePointer;
  artifactReferences?: ArtifactReferenceInput[];
  passageReference?: AttachmentPassagePointer;
  citationReferences?: CitationReferencePointer[];
  messageReferences?: MessageReferencePointer[];
  /** Override only this Run; the Agent definition remains unchanged. */
  providerOverride?: string | null;
  modelOverride?: string | null;
  /** Override only this Run; null delegates to the Agent/runtime default. */
  reasoningEffort?: ReasoningEffort | null;
  /** Compatibility switch for callers that have not adopted reasoningEffort. */
  thinking?: boolean;
}

function resourceId(value: string): string {
  return encodeURIComponent(value);
}

function passagePointer({ attachment_id, start, end }: AttachmentPassagePointer): AttachmentPassagePointer {
  return { attachment_id, start, end };
}

function messagePointer({ thread_id, run_id, role, start, end }: MessageReferencePointer): MessageReferencePointer {
  return { thread_id, run_id, role, start, end };
}

type AnswerQuote = MessageReferencePointer & { excerpt: string };

function citationPointer({ run_id, event_id }: CitationReferencePointer): CitationReferencePointer {
  return { run_id, event_id };
}

async function responseError(response: Response): Promise<Error> {
  const body = await response.json().catch(() => ({}));
  const detail = body.detail;
  return new AlcuinApiError(
    typeof detail === "string"
      ? detail
      : typeof detail?.message === "string"
        ? detail.message
        : `Alcuin API returned ${response.status}`,
    response.status,
    detail,
  );
}

function documentName(disposition: string | null, format: "docx" | "md", defaultTitle: string) {
  const fallback = `${defaultTitle}.${format}`;
  const encoded = /(?:^|;)\s*filename\*=UTF-8'[^']*'([^;\s]+)/i.exec(disposition ?? "")?.[1];
  const quoted = /(?:^|;)\s*filename="([^"]+)"/i.exec(disposition ?? "")?.[1];
  let name = quoted;
  if (encoded) {
    try { name = decodeURIComponent(encoded); } catch { return fallback; }
  }
  if (!name || !name.toLowerCase().endsWith("." + format) || name.length > 180 ||
      name.startsWith(".") || /[\/\\<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)) return fallback;
  return name;
}

function threadMessagesPath(
  threadId: string,
  options: ListThreadMessagesOptions = {},
  collection: "messages" | "branch-history" = "messages",
): string {
  const search = new URLSearchParams();
  if (options.after !== undefined) search.set("after", String(options.after));
  if (options.limit !== undefined) search.set("limit", String(options.limit));
  const query = search.toString();
  return `/v1/threads/${resourceId(threadId)}/${collection}${query ? `?${query}` : ""}`;
}

export function createAlcuinClient(options: AlcuinClientOptions) {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const workspaceId = options.workspaceId.trim();
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  if (!/^https?:\/\//.test(baseUrl)) throw new Error("Alcuin baseUrl must use http or https");
  if (!workspaceId) throw new Error("Alcuin workspaceId is required");
  const headers = { "Content-Type": "application/json", "X-Alcuin-Workspace": workspaceId };

  async function send(path: string, init?: RequestInit) {
    const response = await fetchImpl(`${baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...init?.headers },
    });
    if (!response.ok) {
      throw await responseError(response);
    }
    return response;
  }

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    return (await send(path, init)).json();
  }

  async function submitTask(threadId: string, payload: TaskCreate) {
    const response = await send(`/v1/threads/${resourceId(threadId)}/tasks`, {
      method: "POST", body: JSON.stringify(payload),
    });
    return { task: await response.json() as Task, created: response.status === 201 };
  }

  return {
  ensureChatAgent: () => request<Agent>("/v1/studio/chat-agent", { method: "POST" }),
  bootstrap: () => request<BootstrapPayload>("/v1/bootstrap"),
  getMessageReferenceContext: (pointer: MessageReferencePointer, signal?: AbortSignal) =>
    request<MessageReferenceContext>("/v1/search/messages/context", {
      method: "POST", body: JSON.stringify(messagePointer(pointer)), cache: "no-store", signal,
    }),
  listMessageCorrections: (pointer: MessageReferencePointer, signal?: AbortSignal) =>
    request<MessageCorrections>("/v1/search/messages/corrections", {
      method: "POST", body: JSON.stringify(messagePointer(pointer)), cache: "no-store", signal,
    }),
  previewMessageReference: (pointer: MessageReferencePointer, signal?: AbortSignal) =>
    request<MessageReferencePart>("/v1/search/messages/preview", {
      method: "POST", body: JSON.stringify(messagePointer(pointer)), cache: "no-store", signal,
    }),
  searchMessages: (query: string, signal?: AbortSignal, options: { quotableOnly?: boolean; threadId?: string } = {}) =>
    request<MessageSearchHit[]>("/v1/search/messages", { method: "POST", body: JSON.stringify({ query, thread_id: options.threadId, quotable_only: options.quotableOnly || undefined }), signal, cache: "no-store" }),
  savePassage: (pointer: MessageReferencePointer, signal?: AbortSignal) =>
    request<SavedPassage>("/v1/saved-passages", {
      method: "POST", body: JSON.stringify(messagePointer(pointer)), signal, cache: "no-store",
    }),
  searchSavedPassages: (query = "", signal?: AbortSignal, before?: string) =>
    request<SavedPassagePage>("/v1/saved-passages/search", {
      method: "POST", body: JSON.stringify({ query, before }), signal, cache: "no-store",
    }),
  async removeSavedPassage(id: string, signal?: AbortSignal): Promise<void> {
    if (!id || id === "." || id === "..") throw new TypeError("Invalid saved passage ID");
    await send(`/v1/saved-passages/${resourceId(id)}`, { method: "DELETE", signal, cache: "no-store" });
  },
  listPendingRequests: async (signal?: AbortSignal, options?: {
    limit?: number;
    after?: Pick<PendingRequestItem, "requested_at" | "request_id">;
  }) => {
    const { limit, after } = options ?? {};
    const params = new URLSearchParams();
    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new RangeError("limit must be an integer between 1 and 50");
      }
      params.set("limit", String(limit));
    }
    if (after) {
      params.set("after_at", after.requested_at);
      params.set("after_id", after.request_id);
    }
    const path = "/v1/pending-requests";
    return request<PendingRequestIndex>(params.size ? `${path}?${params}` : path, { signal, cache: "no-store" });
  },
  async previewPendingRequest(item: PendingRequestItem, signal?: AbortSignal) {
    const query = new URLSearchParams({ kind: item.kind });
    const preview = await request<PendingRequestPreview>(
      `/v1/runs/${resourceId(item.run_id)}/pending-requests/${resourceId(item.request_id)}?${query}`,
      { signal, cache: "no-store" },
    );
    if (preview.run_id !== item.run_id || preview.request_id !== item.request_id || preview.kind !== item.kind
      || preview.thread_id !== item.thread_id || preview.task_id !== item.task_id) {
      throw new Error("Preview does not match the selected request");
    }
    return preview;
  },
  listTaskActivity: (options: { scope?: TaskActivityScope; limit?: number; cursor?: string; signal?: AbortSignal } = {}) => {
    const { scope = "all", limit = 20, cursor, signal } = options;
    const query = new URLSearchParams({ scope, limit: String(limit) });
    if (cursor !== undefined) query.set("cursor", cursor);
    return request<TaskActivityPage>(`/v1/task-activity?${query}`, { signal, cache: "no-store" });
  },
  listRuns: (signal?: AbortSignal, options?: { needsAttention?: boolean; before?: string }) => {
    const params = new URLSearchParams();
    if (options?.needsAttention) params.set("needs_attention", "true");
    if (options?.before !== undefined) params.set("before", options.before);
    return request<Run[]>(params.size ? `/v1/runs?${params}` : "/v1/runs", { signal });
  },
  listProviders: () => request<ProviderStatus[]>("/v1/providers"),
  startRealtimeVoice: (threadId: string, sdp: string, signal?: AbortSignal) =>
    request<{ sdp: string; model: string }>("/v1/media/realtime/sessions", {
      method: "POST", body: JSON.stringify({ thread_id: threadId, sdp }), signal, cache: "no-store",
    }),
  transcribeAudio: async (file: File, signal?: AbortSignal) => {
    const form = new FormData();
    form.append("file", file);
    const result = await fetchImpl(`${baseUrl}/v1/media/transcriptions`, {
      method: "POST", headers: { "X-Alcuin-Workspace": workspaceId }, body: form, signal,
    });
    if (!result.ok) throw await responseError(result);
    return result.json() as Promise<{ text: string; model: string }>;
  },
  readRunAloud: async (runId: string, signal?: AbortSignal, start = 0) => {
    const query = start ? `?start=${encodeURIComponent(start)}` : "";
    const result = await fetchImpl(`${baseUrl}/v1/runs/${resourceId(runId)}/speech${query}`, {
      method: "POST", headers: { "X-Alcuin-Workspace": workspaceId }, signal,
    });
    if (!result.ok) throw await responseError(result);
    const next = Number(result.headers.get("X-Alcuin-Speech-Next"));
    return { audio: await result.blob(), next: Number.isSafeInteger(next) && next > start ? next : null };
  },
  generateImage: (prompt: string, signal?: AbortSignal) =>
    request<{ attachment: AttachmentResource; model: string; prompt: string }>("/v1/media/images", {
      method: "POST", body: JSON.stringify({ prompt }), cache: "no-store", signal,
    }),
  editImage: (threadId: string, attachmentId: string, prompt: string, signal?: AbortSignal) =>
    request<{ attachment: AttachmentResource; model: string; prompt: string }>(
      `/v1/threads/${resourceId(threadId)}/attachments/${resourceId(attachmentId)}/image-edits`,
      { method: "POST", body: JSON.stringify({ prompt }), cache: "no-store", signal },
    ),
  getRun: async (runId: string, signal?: AbortSignal, after?: number) => {
    if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) {
      throw new RangeError("after must be a nonnegative integer");
    }
    const path = `/v1/runs/${encodeURIComponent(runId)}`;
    return request<Run & { events: ExecutionEvent[] }>(after === undefined ? path : `${path}?after=${after}`, { signal });
  },
  cancelRun: (runId: string, signal?: AbortSignal) => request<Run & { events: ExecutionEvent[] }>(`/v1/runs/${resourceId(runId)}/cancel`, { method: "POST", signal }),
  getRunCitations: (runId: string) => request<ExecutionEvent[]>(`/v1/runs/${resourceId(runId)}/citations`),
  rewritePreview: (runId: string, signal?: AbortSignal) =>
    request<{ artifact_id: string; source_version: number; replacement: string }>(`/v1/runs/${resourceId(runId)}/rewrite-preview`, { cache: "no-store", signal }),
  rewriteReceipt: (runId: string, signal?: AbortSignal) =>
    request<{ artifact_id: string; applied_version: number } | null>(`/v1/runs/${resourceId(runId)}/rewrite-receipt`, { cache: "no-store", signal }),
  applyRewrite: (runId: string, signal?: AbortSignal) => request<{ artifact_id: string; applied_version: number }>(
    `/v1/runs/${resourceId(runId)}/apply-rewrite`, { method: "POST", signal }),
  getTask: (taskId: string, signal?: AbortSignal) => request<Task>(`/v1/tasks/${resourceId(taskId)}`, { signal }),
  getTaskReportReceipts: (taskId: string, planId: string, signal?: AbortSignal, locale?: "zh" | "en") => {
    const query = new URLSearchParams({ plan_id: planId });
    if (locale) query.set("locale", locale);
    return request<TaskReportReceipt[]>(`/v1/tasks/${resourceId(taskId)}/result/receipts?${query}`, { cache: "no-store", signal });
  },
  downloadTaskReport: async (taskId: string, report: TaskReportRequest, signal?: AbortSignal) => {
    const { plan_id, title, format, locale, steps, receipt_keys } = report;
    const response = await fetchImpl(`${baseUrl}/v1/tasks/${resourceId(taskId)}/result/download`, {
      method: "POST", cache: "no-store", signal,
      headers: { "X-Alcuin-Workspace": workspaceId, "Content-Type": "application/json" },
      body: JSON.stringify({
        plan_id, title, format, locale, steps: steps.map(({ step_id, run_id }) => ({ step_id, run_id })),
        ...(receipt_keys?.length ? { receipt_keys } : {}),
      }),
    });
    if (!response.ok) throw await responseError(response);
    const blob = await response.blob();
    const type = format === "md" ? "text/markdown" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    if (!blob.size || blob.type.split(";")[0] !== type) throw new Error("Invalid task document");
    return { blob, filename: documentName(response.headers.get("Content-Disposition"), format,
      locale === "zh" ? "任务结果" : "Task results") };
  },
  listTasks: (options: {
    threadId?: string; statuses?: Task["status"][]; limit?: number; currentFirst?: boolean; signal?: AbortSignal;
  } = {}) => {
    const search = new URLSearchParams();
    if (options.threadId) search.set("thread_id", options.threadId);
    for (const status of options.statuses ?? []) search.append("status", status);
    if (options.currentFirst) search.set("current_first", "true");
    if (options.limit !== undefined) search.set("limit", String(options.limit));
    const query = search.toString();
    return request<Task[]>(`/v1/tasks${query ? `?${query}` : ""}`, { signal: options.signal, cache: "no-store" });
  },
  createTask: async (threadId: string, payload: TaskCreate) => (await submitTask(threadId, payload)).task,
  submitTask,
  checkTaskSubmission: (threadId: string, submissionId: string, signal?: AbortSignal) =>
    request<{ task_id: string | null }>(`/v1/threads/${resourceId(threadId)}/task-submissions/${resourceId(submissionId)}`, {
      cache: "no-store", signal,
    }),
  proposeTaskPlan: (threadId: string, payload: TaskPlanProposalRequest, signal?: AbortSignal) =>
    request<TaskPlanProposal>(`/v1/threads/${resourceId(threadId)}/task-plan-proposals`, {
      method: "POST",
      body: JSON.stringify(payload),
      signal,
    }),
  updateTaskPlan: (taskId: string, payload: TaskPlanUpdate) =>
    request<Task>(`/v1/tasks/${resourceId(taskId)}/plan`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  commandTask: (taskId: string, payload: TaskCommand) =>
    request<Task>(`/v1/tasks/${resourceId(taskId)}/commands`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getThread: (threadId: string, signal?: AbortSignal) =>
    request<ThreadDetail>(`/v1/threads/${resourceId(threadId)}`, { signal }),
  getThreadReply: (threadId: string, runId: string, signal?: AbortSignal) =>
    request<ThreadReply>(`/v1/threads/${resourceId(threadId)}/runs/${resourceId(runId)}/reply`, { signal, cache: "no-store" }),
  branchThread: (threadId: string, { run_id, request_id }: ThreadBranchRequest, signal?: AbortSignal) =>
    request<Thread>(`/v1/threads/${resourceId(threadId)}/branches`, {
      method: "POST", body: JSON.stringify({ run_id, request_id }), signal, cache: "no-store",
    }),
  getBranchHistory: (threadId: string, options: Pick<ListThreadMessagesOptions, "after" | "limit"> = {}, signal?: AbortSignal) =>
    request<ThreadBranchMessage[]>(threadMessagesPath(threadId, options, "branch-history"), { signal, cache: "no-store" }),
  ensureThreadTitle: (threadId: string, signal?: AbortSignal) =>
    request<Thread>(`/v1/threads/${resourceId(threadId)}/title/ensure`, { method: "POST", signal }),
  getThreadTitle: (threadId: string, signal?: AbortSignal) =>
    request<Thread>(`/v1/threads/${resourceId(threadId)}/title`, { signal }),
  renameThread: (threadId: string, title: string, expectedTitle: string, signal?: AbortSignal) =>
    request<Thread>(`/v1/threads/${resourceId(threadId)}/title`, {
      method: "PATCH",
      body: JSON.stringify({ title, expected_title: expectedTitle }),
      signal,
    }),
  listThreadMessages: (
    threadId: string,
    options: ListThreadMessagesOptions = {},
  ) => request<ThreadMessage[]>(threadMessagesPath(threadId, options), { signal: options.signal }),
  getRunContext: (runId: string) =>
    request<ContextAssembly>(`/v1/runs/${resourceId(runId)}/context`),
  createThread: (
    agentId?: string,
    context: Record<string, unknown> = {},
    agentVersionId?: string,
  ) =>
    request<Thread>("/v1/threads", {
      method: "POST",
      body: JSON.stringify({
        agent_id: agentId,
        context,
        ...(agentVersionId === undefined ? {} : { agent_version_id: agentVersionId }),
      }),
    }),
  createRun: (
    threadId: string,
    input: string,
    attachmentIds: string[] = [],
    options?: CreateRunOptions | boolean,
  ) => {
    const runOptions: CreateRunOptions = typeof options === "boolean"
      ? { thinking: options }
      : options ?? { thinking: true };
    return request<Run>(`/v1/threads/${resourceId(threadId)}/runs`, {
      method: "POST",
      body: JSON.stringify({
        input,
        attachment_ids: attachmentIds,
        ...(runOptions.webQuery === undefined ? {} : { web_query: runOptions.webQuery }),
        ...(runOptions.revisesRunId === undefined ? {} : { revises_run_id: runOptions.revisesRunId }),
        ...(runOptions.correctsReply && { corrects_reply: {
          ...messagePointer(runOptions.correctsReply), excerpt: runOptions.correctsReply.excerpt,
        } }),
        ...(runOptions.updatesAnswer === undefined ? {} : { updates_answer: citationPointer(runOptions.updatesAnswer) }),
        ...(runOptions.followupToRunId === undefined ? {} : { followup_to_run_id: runOptions.followupToRunId }),
        ...(runOptions.followupDelivery === undefined ? {} : { followup_delivery: runOptions.followupDelivery }),
        ...(runOptions.artifactReferences === undefined ? {} : {
          artifact_references: runOptions.artifactReferences.map(({ artifact_id, expected_version, selection }) => ({
            artifact_id, expected_version,
            ...(selection ? { selection: { start: selection.start, end: selection.end } } : {}),
          })),
        }),
        ...(runOptions.messageReferences?.length ? { message_references: runOptions.messageReferences.map(messagePointer) } : {}),
        ...(runOptions.passageReference ? { passage_reference: passagePointer(runOptions.passageReference) } : {}),
        ...(runOptions.citationReferences?.length ? { citation_references: runOptions.citationReferences.map(citationPointer) } : {}),
        ...(runOptions.thinking === undefined ? {} : { thinking: runOptions.thinking }),
        ...(runOptions.providerOverride == null ? {} : { provider_override: runOptions.providerOverride }),
        ...(runOptions.modelOverride == null ? {} : { model_override: runOptions.modelOverride }),
        ...(runOptions.reasoningEffort == null ? {} : { reasoning_effort: runOptions.reasoningEffort }),
      }),
    });
  },
  uploadAttachment: async (file: File, uploadId: string) => {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("upload_id", uploadId);
    const response = await fetchImpl(`${baseUrl}/v1/attachments`, {
      method: "POST",
      headers: { "X-Alcuin-Workspace": workspaceId },
      body: form,
    });
    if (!response.ok) {
      throw await responseError(response);
    }
    return response.json() as Promise<AttachmentResource>;
  },
  getAttachment: (attachmentId: string, signal?: AbortSignal) =>
    request<AttachmentResource>(`/v1/attachments/${resourceId(attachmentId)}`, { cache: "no-store", signal }),
  readAttachmentSource: (threadId: string, attachmentId: string, offset: number, signal?: AbortSignal) =>
    request<AttachmentSourcePage>(`/v1/threads/${resourceId(threadId)}/attachments/${resourceId(attachmentId)}/passage-source?offset=${offset}`, {
      cache: "no-store", signal,
    }),
  previewAttachmentPassage: (threadId: string, pointer: AttachmentPassagePointer, signal?: AbortSignal) =>
    request<AttachmentPassageMessagePart>(`/v1/threads/${resourceId(threadId)}/passage-preview`, {
      method: "POST", body: JSON.stringify(passagePointer(pointer)), cache: "no-store", signal,
    }),
  previewCitation: (threadId: string, pointer: CitationReferencePointer, signal?: AbortSignal) =>
    request<CitationReferenceMessagePart>(`/v1/threads/${resourceId(threadId)}/citation-preview`, {
      method: "POST", body: JSON.stringify(citationPointer(pointer)), cache: "no-store", signal,
    }),
  citationOrigin: (threadId: string, pointer: CitationReferencePointer, signal?: AbortSignal) =>
    request<CitationOrigin>(`/v1/threads/${resourceId(threadId)}/citation-origin`, {
      method: "POST", body: JSON.stringify(citationPointer(pointer)), cache: "no-store", signal,
    }),
  citationPassage: (threadId: string, pointer: CitationReferencePointer, signal?: AbortSignal) =>
    request<CitationPassage>(`/v1/threads/${resourceId(threadId)}/citation-passage`, {
      method: "POST", body: JSON.stringify(citationPointer(pointer)), cache: "no-store", signal,
    }),
  findAttachmentPassage: (attachmentId: string, quote: string, occurrence = 1, signal?: AbortSignal) =>
    request<AttachmentPassage>(`/v1/attachments/${resourceId(attachmentId)}/passages`, {
      method: "POST",
      body: JSON.stringify({ quote, occurrence }),
      cache: "no-store",
      signal,
    }),
  getStagedAttachment: (attachmentId: string, signal?: AbortSignal, expectedSha256?: string) =>
    request<AttachmentResource>(`/v1/attachments/${resourceId(attachmentId)}?staged=true`, {
      cache: "no-store", signal,
      headers: expectedSha256 ? { "X-Alcuin-Expected-SHA256": expectedSha256 } : {},
    }),
  getAttachmentContent: async (attachmentId: string, signal?: AbortSignal, expectedSha256?: string) => {
    const response = await fetchImpl(`${baseUrl}/v1/attachments/${resourceId(attachmentId)}/content`, {
      headers: {
        "X-Alcuin-Workspace": workspaceId,
        ...(expectedSha256 !== undefined ? { "X-Alcuin-Expected-SHA256": expectedSha256 } : {}),
      },
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      throw await responseError(response);
    }
    return response.blob();
  },
  getTextAttachmentPreview: async (attachmentId: string, signal?: AbortSignal) => {
    const response = await fetchImpl(`${baseUrl}/v1/attachments/${resourceId(attachmentId)}/content?preview=true`, {
      headers: { "X-Alcuin-Workspace": workspaceId },
      cache: "no-store",
      signal,
    });
    if (!response.ok) throw await responseError(response);
    return { blob: await response.blob(), truncated: response.headers.get("X-Alcuin-Preview-Truncated") === "true" };
  },
  deleteAttachment: async (attachmentId: string) => {
    const response = await fetchImpl(`${baseUrl}/v1/attachments/${resourceId(attachmentId)}`, {
      method: "DELETE",
      headers: { "X-Alcuin-Workspace": workspaceId },
    });
    if (!response.ok) {
      throw await responseError(response);
    }
  },
  listArtifacts: (threadId: string, limit = 50) => {
    const search = new URLSearchParams({ limit: String(limit) });
    return request<ArtifactResource[]>(`/v1/threads/${resourceId(threadId)}/artifacts?${search}`);
  },
  getArtifact: (artifactId: string, signal?: AbortSignal) =>
    request<ArtifactResource>(`/v1/artifacts/${resourceId(artifactId)}`, { cache: "no-store", signal }),
  downloadReply: async (threadId: string, runId: string, format: "docx" | "md", locale: "en" | "zh", signal?: AbortSignal) => {
    const query = new URLSearchParams({ format, locale });
    const path = `/v1/threads/${resourceId(threadId)}/runs/${resourceId(runId)}/reply/download`;
    const response = await fetchImpl(`${baseUrl}${path}?${query}`, {
      headers: { "X-Alcuin-Workspace": workspaceId }, cache: "no-store", signal,
    });
    if (!response.ok) throw await responseError(response);
    return { blob: await response.blob(), filename: documentName(response.headers.get("Content-Disposition"), format,
      locale === "zh" ? "Alcuin 回复" : "Alcuin reply") };
  },
  downloadArtifact: async (artifactId: string, format: "docx" | "html" | "md") => {
    const query = new URLSearchParams({ format });
    const response = await fetchImpl(`${baseUrl}/v1/artifacts/${resourceId(artifactId)}/download?${query}`, {
      headers: { "X-Alcuin-Workspace": workspaceId },
    });
    if (!response.ok) throw await responseError(response);
    return response.blob();
  },
  updateArtifact: (artifactId: string, payload: UpdateArtifactPayload) =>
    request<ArtifactResource>(`/v1/artifacts/${resourceId(artifactId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  createAgent: (slug: string, definition: Agent["definition"]) =>
    request<Agent>("/v1/agents", {
      method: "POST",
      body: JSON.stringify({ slug, definition }),
    }),
  createToolRun: (
    threadId: string,
    input: string,
    name: string,
    arguments_: Record<string, unknown>,
    extensionManifestId: string,
    uiBlockId: string,
  ) =>
    request<Run>(`/v1/threads/${threadId}/runs`, {
      method: "POST",
      body: JSON.stringify({
        input,
        thinking: false,
        requested_tool: {
          name,
          arguments: arguments_,
          extension_manifest_id: extensionManifestId,
          ui_block_id: uiBlockId,
        },
      }),
    }),
  getAnswerReplyReference: (runId: string, inputId: string, signal?: AbortSignal) =>
    request<MessageReferencePart>(`/v1/runs/${resourceId(runId)}/inputs/${resourceId(inputId)}/reply-reference`, {
      cache: "no-store", signal,
    }),
  // A bare selection retains the original Task step contract.
  answerInput: (runId: string, inputId: string, answer: string, skip = false,
    selection?: AnswerQuote | { reply: AnswerQuote }) => {
    const chat = selection && "reply" in selection;
    const reference = chat ? selection.reply : selection;
    if (reference && (skip || !answer.trim() || reference.role !== "assistant")) {
      throw new Error("Only an answer can include an earlier assistant reply.");
    }
    return request(`/v1/runs/${resourceId(runId)}/inputs/${resourceId(inputId)}`, {
      method: "POST", body: JSON.stringify({ answer, skip,
        [chat ? "reply_reference" : "step_reference"]: reference && { ...messagePointer(reference), excerpt: reference.excerpt },
      }),
    });
  },
  decideApproval: (runId: string, approvalId: string, decision: "approved" | "denied", note?: string, correction?: string) => {
    if (correction !== undefined && (decision !== "denied" || !correction.trim())) {
      throw new Error("A change request requires a denial and a non-empty instruction.");
    }
    return request(`/v1/runs/${resourceId(runId)}/approvals/${resourceId(approvalId)}`, {
      method: "POST",
      body: JSON.stringify({ decision, ...(note?.trim() ? { note: note.trim() } : {}), correction: correction?.trim() }),
    });
  },
  createAgentVersion: (agentId: string, definition: Agent["definition"]) =>
    request<Agent>(`/v1/agents/${resourceId(agentId)}/versions`, {
      method: "POST",
      body: JSON.stringify({ definition }),
    }),
  /** Compatibility alias for createAgentVersion. */
  saveAgent: (agentId: string, definition: Agent["definition"]) =>
    request<Agent>(`/v1/agents/${resourceId(agentId)}/versions`, {
      method: "POST",
      body: JSON.stringify({ definition }),
    }),
  listAgentVersions: (agentId: string) =>
    request<AgentVersion[]>(`/v1/agents/${resourceId(agentId)}/versions`),
  getAgentVersion: (agentId: string, versionId: string, signal?: AbortSignal) =>
    request<AgentVersion>(
      `/v1/agents/${resourceId(agentId)}/versions/${resourceId(versionId)}`,
      { signal },
    ),
  publishAgentVersion: (agentId: string, versionId: string) =>
    request<Agent>(
      `/v1/agents/${resourceId(agentId)}/versions/${resourceId(versionId)}/publish`,
      { method: "POST" },
    ),
  /** Compatibility endpoint that publishes the Agent's current builder version. */
  publishAgent: (agentId: string) =>
    request<Agent>(`/v1/agents/${resourceId(agentId)}/publish`, { method: "POST" }),
  listSkills: () => request<Skill[]>("/v1/skills"),
  createSkill: (payload: CreateSkillPayload) =>
    request<Skill>("/v1/skills", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setSkillEnabled: (skillId: string, enabled: boolean) =>
    request<Skill>(`/v1/skills/${resourceId(skillId)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  listRules: () => request<Rule[]>("/v1/rules"),
  createRule: (payload: CreateRulePayload) =>
    request<Rule>("/v1/rules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  setRuleEnabled: (ruleId: string, enabled: boolean) =>
    request<Rule>(`/v1/rules/${resourceId(ruleId)}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  getPreferences: () => request<WorkspacePreferences>("/v1/preferences"),
  updatePreferences: (expectedRevision: number, content: string) =>
    request<WorkspacePreferences>("/v1/preferences", {
      method: "PATCH",
      body: JSON.stringify({ expected_revision: expectedRevision, content }),
    }),
  getThreadConfiguration: (threadId: string) =>
    request<ThreadConfiguration>(`/v1/threads/${resourceId(threadId)}/configuration`),
  updateThreadConfiguration: (
    threadId: string,
    payload: {
      expected_revision: number;
      active_skill_version_ids: string[];
      manual_rule_version_ids: string[];
    },
  ) => request<ThreadConfiguration>(`/v1/threads/${resourceId(threadId)}/configuration`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  }),
  inspectPluginPackage: async (file: File) => {
    const form = new FormData();
    form.append("file", file, file.name);
    const response = await fetchImpl(`${baseUrl}/v1/plugins/inspect`, {
      method: "POST",
      headers: { "X-Alcuin-Workspace": workspaceId },
      body: form,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = body.detail;
      throw new Error(
        typeof detail === "string"
          ? detail
          : typeof detail?.message === "string"
            ? detail.message
            : `Alcuin API returned ${response.status}`,
      );
    }
    return response.json() as Promise<PluginInspection>;
  },
  installPluginPackage: async (file: File, inspectionReceipt: string) => {
    const form = new FormData();
    form.append("file", file, file.name);
    form.append("inspection_receipt", inspectionReceipt);
    const response = await fetchImpl(`${baseUrl}/v1/plugins/install`, {
      method: "POST",
      headers: { "X-Alcuin-Workspace": workspaceId },
      body: form,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = body.detail;
      throw new Error(
        typeof detail === "string"
          ? detail
          : typeof detail?.message === "string"
            ? detail.message
            : `Alcuin API returned ${response.status}`,
      );
    }
    return response.json() as Promise<PluginInstallResult>;
  },
  createKnowledgeSource: (name: string, description: string) =>
    request<KnowledgeSource>("/v1/knowledge/sources", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    }),
  ingestKnowledgeDocument: (
    sourceId: string,
    document: { title: string; content: string; source_uri?: string; metadata?: Record<string, unknown> },
  ) =>
    request<{ document: KnowledgeDocument; indexed: boolean }>(
      `/v1/knowledge/sources/${sourceId}/documents`,
      { method: "POST", body: JSON.stringify(document) },
    ),
  uploadKnowledgeFile: async (sourceId: string, file: File, title?: string) => {
    const form = new FormData();
    form.append("file", file, file.name);
    if (title?.trim()) form.append("title", title.trim());
    const response = await fetchImpl(`${baseUrl}/v1/knowledge/sources/${sourceId}/files`, {
      method: "POST",
      headers: { "X-Alcuin-Workspace": workspaceId },
      body: form,
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      const detail = body.detail;
      throw new Error(typeof detail === "string" ? detail : `Alcuin API returned ${response.status}`);
    }
    return response.json() as Promise<{
      document: KnowledgeDocument;
      indexed: boolean;
      parsed: { filename: string; kind: string; characters: number };
    }>;
  },
  healthExtension: (extensionId: string) =>
    request<{ status: string; details: Record<string, unknown> }>(`/v1/extensions/${extensionId}/health`, {
      method: "POST",
    }),
  inspectExtensionManifest: (manifest: Record<string, unknown>) =>
    request<ExtensionInspection>("/v1/extensions/inspect", {
      method: "POST",
      body: JSON.stringify({ manifest }),
    }),
  importMcpExtension: (payload: {
    name: string;
    extension_id: string;
    version?: string;
    description?: string;
    selected_tools?: string[];
    entrypoint: Record<string, unknown>;
  }) => request<ExtensionInspection>("/v1/extensions/import/mcp", {
    method: "POST",
    body: JSON.stringify(payload),
  }),
  importOpenApiExtension: (payload: {
    name: string;
    extension_id: string;
    spec_text?: string;
    spec_url?: string;
    base_url?: string;
    selected_operations?: string[];
    auth: "none" | "api_key" | "bearer";
  }) => request<ExtensionInspection>("/v1/extensions/import/openapi", {
    method: "POST",
    body: JSON.stringify(payload),
  }),
  installExtension: (manifest: ExtensionInspection["manifest"]) =>
    request<Extension>("/v1/extensions", {
      method: "POST",
      body: JSON.stringify({ manifest, credential_refs: {} }),
    }),
  bindExtensionCredentials: (extensionId: string, credentialRefs: Record<string, string>) =>
    request<Extension>(`/v1/extensions/${extensionId}/credentials`, {
      method: "PATCH",
      body: JSON.stringify({ credential_refs: credentialRefs }),
    }),
  setExtension: (extensionId: string, enabled: boolean) =>
    request<Extension>(`/v1/extensions/${extensionId}`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  createEmbedSession: (agentId: string, origin: string) =>
    request<{ token: string; expires_at: number; agent_version_id: string; origin: string }>("/v1/embed/sessions", {
      method: "POST",
      body: JSON.stringify({
        agent_id: agentId,
        origin,
        allowed_actions: ["thread:create", "run:create", "run:read", "approval:decide"],
      }),
    }),
  streamRun: async (
    runId: string,
    onEvent: (event: ExecutionEvent) => void,
    after = 0,
    signal?: AbortSignal,
    options?: { onOpen?: () => void; maxReconnects?: number },
  ) => {
    await streamJsonSse({
      url: `${baseUrl}/v1/runs/${resourceId(runId)}/events`,
      headers,
      lastEventId: after,
      fetcher: fetchImpl,
      signal,
      ...options,
      onEvent(value) {
        const event = executionEventFromCanonicalFrame(value);
        if (!event) throw new SseProtocolError("Canonical SSE frame is not an ExecutionEvent");
        onEvent(event);
      },
      isTerminal(value) {
        if (!value || typeof value !== "object") return false;
        return ["run.completed", "run.failed", "run.cancelled"].includes(
          String((value as Record<string, unknown>).type ?? ""),
        );
      },
    });
  },
  streamTask: async (
    taskId: string,
    onEvent: (event: TaskEvent) => void,
    after = 0,
    signal?: AbortSignal,
  ) => {
    await streamJsonSse({
      url: `${baseUrl}/v1/tasks/${resourceId(taskId)}/events`,
      headers,
      lastEventId: after,
      fetcher: fetchImpl,
      signal,
      onEvent(value) {
        const event = taskEventFromCanonicalFrame(value);
        if (!event) throw new SseProtocolError("Canonical SSE frame is not a TaskEvent");
        onEvent(event);
      },
      isTerminal(value) {
        if (!value || typeof value !== "object") return false;
        return ["task.completed", "task.failed", "task.cancelled"].includes(
          String((value as Record<string, unknown>).type ?? ""),
        );
      },
    });
  },
  /** Compatibility stream for hosts that explicitly consume Alcuin chat frames. */
  streamRunChat: async (
    runId: string,
    onEvent: (event: ExecutionEvent) => void,
    after = 0,
  ) => {
    await streamJsonSse({
      url: `${baseUrl}/v1/runs/${resourceId(runId)}/events?protocol=chat`,
      headers,
      lastEventId: after,
      fetcher: fetchImpl,
      onEvent(value) {
        const event = executionEventFromChatFrame(value);
        if (event) onEvent(event);
      },
      isTerminal(value) {
        return Boolean(value && typeof value === "object" && (value as Record<string, unknown>).type === "done");
      },
    });
  },
  };
}

export type AlcuinClient = ReturnType<typeof createAlcuinClient>;

export function taskEventFromCanonicalFrame(value: unknown): TaskEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string"
    || typeof row.workspace_id !== "string"
    || typeof row.task_id !== "string"
    || typeof row.type !== "string"
    || typeof row.timestamp !== "string"
    || typeof row.sequence !== "number"
    || !Number.isSafeInteger(row.sequence)
    || row.sequence < 1
    || !row.payload
    || typeof row.payload !== "object"
    || Array.isArray(row.payload)
  ) return null;
  return row as unknown as TaskEvent;
}

/**
 * Validate the stable event envelope without rejecting an event name introduced
 * by a newer Runtime adapter. Consumers can therefore retain and render unknown
 * trace events while upgrading their known vocabulary independently.
 */
export function executionEventFromCanonicalFrame(value: unknown): ExecutionEvent | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    typeof row.id !== "string"
    || typeof row.run_id !== "string"
    || typeof row.type !== "string"
    || typeof row.timestamp !== "string"
    || typeof row.sequence !== "number"
    || !Number.isSafeInteger(row.sequence)
    || row.sequence < 0
    || !row.payload
    || typeof row.payload !== "object"
    || Array.isArray(row.payload)
  ) return null;
  return {
    id: row.id,
    run_id: row.run_id,
    sequence: row.sequence,
    type: row.type,
    timestamp: row.timestamp,
    payload: row.payload as Record<string, unknown>,
  };
}

export function executionEventFromChatFrame(value: unknown): ExecutionEvent | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const base = {
    id: String(row.eventId ?? `${row.runId ?? "run"}-${row.sequence ?? 0}`),
    run_id: String(row.runId ?? ""),
    sequence: Number(row.sequence ?? 0),
    timestamp: String(row.timestamp ?? new Date().toISOString()),
  };
  if (row.type === "meta") return { ...base, type: "run.started", payload: {
    provider: row.provider,
    model: row.chatModel,
    runtime: row.runtime,
    thinking: row.thinking,
    reasoning_effort: row.reasoningEffort,
    input_modalities: row.inputModalities,
    attachment_count: row.attachmentCount,
  } };
  if (row.type === "thinking-delta") return { ...base, type: "reasoning.delta", payload: { delta: row.textDelta } };
  if (row.type === "text-delta") return { ...base, type: "message.delta", payload: { delta: row.textDelta } };
  if (row.type === "tool-call") return { ...base, type: "tool.requested", payload: {
    ...(typeof row.call_id === "string" ? { call_id: row.call_id } : {}),
    tool: row.name,
    arguments: row.input,
    summary: row.summary,
    mutating: row.mutating,
  } };
  if (row.type === "tool-result" && row.name === "web.search" && row.source === "user_web_query") {
    const { outcome, result_count, degraded } = row;
    if ((outcome !== "results" && outcome !== "empty" && outcome !== "unavailable" && outcome !== "cancelled")
      || typeof result_count !== "number" || !Number.isInteger(result_count) || result_count < 0 || result_count > 5
      || typeof degraded !== "boolean") return null;
    const status = { results: "succeeded", empty: "succeeded", unavailable: "failed", cancelled: "cancelled" }[outcome];
    return { ...base, type: "tool.completed", payload: {
      ...(typeof row.call_id === "string" ? { call_id: row.call_id } : {}),
      tool: "web.search", source: "user_web_query", status, outcome, result_count, degraded,
    } };
  }
  if (row.type === "tool-result") return { ...base, type: "tool.completed", payload: {
    ...(typeof row.call_id === "string" ? { call_id: row.call_id } : {}),
    tool: row.name,
    status: row.status === "success" ? "succeeded" : row.status,
    result_summary: row.outputPreview,
  } };
  if (row.type === "approval-required" || row.type === "approval-decided") {
    const { type: _type, eventId: _eventId, runId: _runId, sequence: _sequence, timestamp: _timestamp, ...payload } = row;
    void _type; void _eventId; void _runId; void _sequence; void _timestamp;
    return { ...base, type: row.type === "approval-required" ? "approval.required" : "approval.decided", payload };
  }
  if (row.type === "input-required" || row.type === "input-answered") {
    const { type: _type, eventId: _eventId, runId: _runId, sequence: _sequence, timestamp: _timestamp, ...payload } = row;
    void _type; void _eventId; void _runId; void _sequence; void _timestamp;
    return { ...base, type: row.type === "input-required" ? "input.required" : "input.answered", payload };
  }
  if (row.type === "cancel-requested" || row.type === "cancelled") {
    const { type: _type, eventId: _eventId, runId: _runId, sequence: _sequence, timestamp: _timestamp, ...payload } = row;
    void _type; void _eventId; void _runId; void _sequence; void _timestamp;
    return { ...base, type: row.type === "cancel-requested" ? "run.cancel_requested" : "run.cancelled", payload };
  }
  if (row.type === "artifact-updated") return { ...base, type: "artifact.updated", payload: { artifact: row.artifact } };
  if (row.type === "source-registry") return { ...base, type: "citation.created", payload: Array.isArray(row.sources) ? row.sources[0] ?? {} : {} };
  if (row.type === "error") return { ...base, type: "run.failed", payload: { message: row.message } };
  if (row.type === "done") {
    const mode = row.mode;
    return { ...base, type: "run.completed", payload: {
      status: "completed",
      ...(mode === "provider" || mode === "local_preview" || mode === "tool_receipt" ? { mode } : {}),
    } };
  }
  return null;
}
