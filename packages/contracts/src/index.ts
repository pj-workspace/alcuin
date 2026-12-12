import type { ExecutionEventType } from "./platform";

export * from "./platform";

export type RunStatus =
  | "queued"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "cancel_requested"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * Message status is independent from Run status: a failed Run may still leave a
 * safe, partial assistant message that the conversation can render.
 */
export type MessageStatus = "pending" | "streaming" | "completed" | "failed" | "cancelled";

export interface TextMessagePart {
  type: "text";
  text: string;
  source?: "requested_tool" | "embed";
}

/** Persisted messages contain resource references, never inline data URLs. */
export interface AttachmentMessagePart {
  type: "attachment";
  attachment_id: string;
  kind: "image" | "document";
  name: string;
  media_type: string;
  size_bytes: number;
}

/** Internal Task step input. Studio does not render this as a user-authored bubble. */
export interface TaskInstructionMessagePart {
  type: "task_instruction";
  task_id: string;
  step_id: string;
  text: string;
}

/** Half-open UTF-16 code unit offsets in the saved Markdown source. */
export interface ArtifactSelection {
  start: number;
  end: number;
}

export interface ArtifactReferenceInput {
  selection?: ArtifactSelection;
  artifact_id: string;
  expected_version: number;
}

/** Immutable saved Artifact snapshot attached to one user message. */
export interface ArtifactReferenceMessagePart {
  type: "artifact_reference";
  selection?: ArtifactSelection;
  artifact_id: string;
  version: number;
  title: string;
  content_type: ArtifactResource["content_type"];
  source_run_id: string;
  source_run_status?: RunStatus | "unknown";
  sha256: string;
  content: string;
}

/** Half-open Unicode character offsets in the stored extraction of a bound attachment. */
export interface AttachmentPassagePointer {
  attachment_id: string;
  start: number;
  end: number;
}

export interface AttachmentPassageMessagePart extends AttachmentPassagePointer {
  type: "attachment_passage";
  source_message_id: string;
  sha256: string;
  name: string;
  before: string;
  match: string;
  after: string;
  page_start: number | null;
  page_end: number | null;
}

export interface CitationReferencePointer {
  run_id: string;
  event_id: string;
}

/** The recorded excerpt confirmed by the server when the follow-up was sent. */
export interface CitationReferenceMessagePart extends CitationReferencePointer {
  type: "citation_reference";
  citation_id: string | null;
  source: string;
  label: string;
  locator: string;
  snippet: string;
  retrieved_at: string;
  metadata: Record<string, unknown>;
}

export interface CitationOrigin {
  reference: CitationReferenceMessagePart;
  question: string;
  task_step?: { title: string; goal: string } | null;
  hops: number;
}

export interface CitationPassage {
  before: string;
  excerpt: string;
  after: string;
}

/** Server-verified link to the preceding reply in this conversation. */
export interface FollowupMessagePart {
  type: "followup";
  run_id: string;
  /** Omitted for the original stop-and-send action. */
  delivery?: "after_reply";
}

/** Search terms chosen by the user for this turn. */
export interface WebQueryMessagePart {
  type: "web_query";
  query: string;
}

/** The adjacent message_reference identifies the exact words to correct. */
export interface ReplyCorrectionMessagePart {
  type: "reply_correction";
  run_id: string;
}

export interface QuestionRevisionMessagePart {
  type: "question_revision";
  run_id: string;
  excerpt: string;
}

/** The sibling text part is the new answer. The pointer always identifies the first receipt. */
export interface AnswerUpdateMessagePart extends CitationReferencePointer {
  type: "answer_update";
  input_id: string;
  question: string;
}

export type MessagePart = AnswerUpdateMessagePart | ReplyCorrectionMessagePart | QuestionRevisionMessagePart | WebQueryMessagePart | TextMessagePart | AttachmentMessagePart | TaskInstructionMessagePart | ArtifactReferenceMessagePart | AttachmentPassageMessagePart | CitationReferenceMessagePart | MessageReferencePart | FollowupMessagePart;

export type SkillInvocationMode = "auto" | "always" | "manual";

export interface AgentSkillBinding {
  skill_version_id: string;
  mode: SkillInvocationMode;
}

export interface AgentRuleBinding {
  rule_version_id: string;
}

/** Display-only provenance for a completed task reply in its own thread. */
export interface TaskStepOrigin {
  task_id: string;
  step_id: string;
  ordinal: number;
  title: string;
}

export interface ThreadMessage {
  id: string;
  workspace_id: string;
  thread_id: string;
  run_id: string | null;
  agent_version_id: string | null;
  sequence: number;
  role: "user" | "assistant";
  status: MessageStatus;
  parts: MessagePart[];
  task_step?: TaskStepOrigin;
  can_revise_question?: boolean;
  created_at: string;
  completed_at?: string | null;
}

export interface AgentDefinition {
  schema_version: string;
  identity: { name: string; description: string; icon: string };
  instructions: string;
  model: { provider: string; model: string; credential_ref?: string | null };
  extensions: string[];
  tools: string[];
  knowledge: string[];
  skills: AgentSkillBinding[];
  rules: AgentRuleBinding[];
  runtime: { adapter: string; max_steps: number };
  policies: { mutating_tools: "ask" | "deny" | "auto"; external_side_effects: "ask" | "deny" | "auto" };
  context_policy: Record<string, unknown>;
  output_schema: Record<string, unknown>;
  starter_prompts: string[];
}

export interface AgentVersion {
  id: string;
  workspace_id: string;
  agent_id: string;
  version: number;
  definition: AgentDefinition;
  definition_sha256: string;
  created_at: string;
  published_at: string | null;
}

export interface Agent {
  is_chat_default?: boolean;
  id: string;
  workspace_id: string;
  slug: string;
  name: string;
  description: string;
  status: "draft" | "published";
  current_version_id: string;
  published_version_id: string | null;
  version: number;
  definition: AgentDefinition;
  created_at: string;
  updated_at: string;
}

export interface CreateAgentPayload {
  slug: string;
  definition: AgentDefinition;
}

export interface CreateAgentVersionPayload {
  definition: AgentDefinition;
}

export interface SkillResourceDefinition {
  path: string;
  kind: "reference" | "asset" | "script" | "resource";
  media_type: string;
  size: number;
  digest: string;
  content?: string | null;
}

export interface SkillDefinition {
  name: string;
  description: string;
  instructions: string;
  disable_model_invocation: boolean;
  user_invocable: boolean;
  required_tools: string[];
  paths: string[];
  metadata: Record<string, unknown>;
  resources: SkillResourceDefinition[];
}

export interface Skill {
  id: string;
  workspace_id: string;
  slug: string;
  enabled: boolean;
  current_version_id: string;
  source_kind: "native" | "agent_plugin" | "cursor_plugin";
  source_ref: string | null;
  version: number;
  definition_sha256: string;
  definition: SkillDefinition;
  created_at: string;
  updated_at: string;
  version_created_at: string;
}

export interface CreateSkillPayload {
  slug: string;
  definition: SkillDefinition;
  enabled?: boolean;
  source_kind?: Skill["source_kind"];
  source_ref?: string | null;
}

export type RuleActivation = "always" | "conditional" | "manual";

export interface RuleConditions {
  prompt_terms: string[];
  context_paths: string[];
  file_globs: string[];
}

export interface RuleDefinition {
  name: string;
  description: string;
  content: string;
  activation: RuleActivation;
  conditions: RuleConditions;
  priority: number;
}

export interface Rule {
  id: string;
  workspace_id: string;
  slug: string;
  scope: "workspace" | "thread" | "library";
  thread_id: string | null;
  enabled: boolean;
  current_version_id: string;
  source_kind: "native" | "agent_plugin" | "cursor_plugin";
  source_ref: string | null;
  version: number;
  definition_sha256: string;
  definition: RuleDefinition;
  created_at: string;
  updated_at: string;
  version_created_at: string;
}

export interface CreateRulePayload {
  slug: string;
  scope: Rule["scope"];
  thread_id?: string | null;
  definition: RuleDefinition;
  enabled?: boolean;
  source_kind?: Rule["source_kind"];
  source_ref?: string | null;
}

export interface WorkspacePreferences {
  workspace_id: string;
  revision: number;
  content: string;
  content_sha256: string;
  created_at: string;
  updated_at: string;
}

export interface ThreadConfiguration {
  thread_id: string;
  workspace_id: string;
  agent_version_id: string;
  revision: number;
  active_skill_version_ids: string[];
  manual_rule_version_ids: string[];
  created_at: string;
  updated_at: string;
}

export interface PluginInspectionResource {
  path: string;
  kind: string;
  media_type: string;
  size: number;
  digest: string;
  readable: boolean;
}

export interface PluginBundleInspection {
  format: "agent-plugin-1.0" | "cursor-plugin" | string;
  name: string;
  version: string;
  description: string;
  manifest: Record<string, unknown>;
  skills: Array<{
    name: string;
    description: string;
    disable_model_invocation: boolean;
    user_invocable: boolean;
    paths: string[];
    metadata: Record<string, unknown>;
    resources: PluginInspectionResource[];
    source_path: string;
    content_digest: string;
    required_tools: string[];
  }>;
  rules: Array<{
    name: string;
    description: string;
    activation: RuleActivation;
    conditions: Record<string, unknown>;
    priority: number;
    source_path: string;
    content_digest: string;
    warnings: string[];
  }>;
  mcp_servers: Array<Record<string, unknown>>;
  credential_variables: string[];
  disabled_components: Array<Record<string, unknown>>;
  permissions: Array<Record<string, unknown>>;
  warnings: string[];
  install_state: "ready_for_disabled_install" | string;
}

export interface PluginInspection {
  /** Short-lived authorization to install the exact reviewed archive bytes. */
  inspection_receipt: string;
  /** Display-only digest; never accepted as installation authorization. */
  inspection_digest: string;
  permissions_hash: string;
  policy_revision: string;
  expires_at: number;
  inspection: PluginBundleInspection;
}

export interface PluginInstallResult {
  skills: Skill[];
  rules: Rule[];
  plugin: { format: string; name: string; version: string };
  status: "installed_disabled" | string;
  mcp_servers: Array<Record<string, unknown>>;
  mcp_install_state: string;
  disabled_components: Array<Record<string, unknown>>;
  warnings: string[];
}

export type JsonSchema = Record<string, unknown>;

export interface ExtensionToolContribution {
  name: string;
  description?: string;
  input_schema: JsonSchema;
  output_schema?: JsonSchema | null;
  mutating?: boolean;
  approval?: "auto" | "ask" | "deny";
  method?: string;
  path?: string;
  parameter_locations?: Record<string, "path" | "query" | "body">;
  timeout_seconds?: number;
  max_calls_per_run?: number;
}

export interface ExtensionPermission {
  id: string;
  reason: string;
  risk: "low" | "medium" | "high";
  required: boolean;
}

export interface ExtensionCredentialRequirement {
  id: string;
  type: "api_key" | "bearer" | "oauth" | string;
  required?: boolean;
  description?: string;
}

export type ExtensionEntrypoint =
  | { type: "builtin"; adapter: string }
  | {
      type: "mcp";
      transport: "stdio" | "sse" | "streamable_http";
      command?: string | null;
      args?: string[];
      cwd?: string | null;
      url?: string | null;
    }
  | {
      type: "openapi";
      spec_url?: string | null;
      base_url?: string | null;
      auth?: "none" | "api_key" | "bearer";
    };

export type ExtensionUIValueFormat = "text" | "number" | "status" | "date" | "json";

export interface ExtensionUIDataSource {
  kind: "context" | "artifact" | "tool_result";
  tool?: string;
  path?: string;
}

export interface ExtensionUICardBlock {
  id: string;
  type: "card";
  title: string;
  description?: string;
  source: ExtensionUIDataSource;
  fields: Array<{ label: string; path: string; format?: ExtensionUIValueFormat }>;
}

export interface ExtensionUITableBlock {
  id: string;
  type: "table";
  title: string;
  description?: string;
  source: ExtensionUIDataSource;
  columns: Array<{ label: string; path: string; format?: ExtensionUIValueFormat }>;
  empty_state?: string;
}

export interface ExtensionUIFormBlock {
  id: string;
  type: "form";
  title: string;
  description?: string;
  fields: Array<{
    name: string;
    label: string;
    input: "text" | "textarea" | "number" | "select";
    required?: boolean;
    placeholder?: string;
    default_path?: string;
    options?: string[];
  }>;
  submit: { tool: string; label: string };
}

export type ExtensionUIBlock =
  | ExtensionUICardBlock
  | ExtensionUITableBlock
  | ExtensionUIFormBlock;

export interface ExtensionManifest {
  $schema?: string;
  manifest_version: "1";
  id: string;
  name: string;
  version: string;
  description: string;
  compatibility: string;
  contributions: {
    tools: ExtensionToolContribution[];
    skills: Array<Record<string, unknown>>;
    agent_templates: Array<Record<string, unknown>>;
    knowledge_connectors: Array<Record<string, unknown>>;
    ui_blocks: ExtensionUIBlock[];
  };
  entrypoints: ExtensionEntrypoint[];
  config_schema: JsonSchema;
  permissions: ExtensionPermission[];
  credential_requirements: ExtensionCredentialRequirement[];
}

export interface Extension {
  id: string;
  workspace_id: string;
  manifest_id: string;
  name: string;
  version: string;
  status: "enabled" | "disabled";
  health: "healthy" | "degraded" | "unhealthy" | "unchecked";
  manifest: ExtensionManifest;
  credential_refs: Record<string, string>;
  installed_at: string;
}

export interface ExtensionInspection {
  valid: boolean;
  manifest: ExtensionManifest;
  permission_summary: { total: number; high_risk: string[]; requires_review: boolean };
  entrypoints: Array<Record<string, unknown>>;
  install_state: string;
}

export interface KnowledgeSource {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  status: "ready" | "degraded" | "disabled";
  document_count: number;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeDocument {
  id: string;
  workspace_id: string;
  source_id: string;
  title: string;
  source_uri?: string | null;
  content_hash: string;
  chunk_count: number;
  status: "indexing" | "ready" | "failed";
  metadata: Record<string, unknown>;
  error?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolCatalogEntry {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "extension";
  extension_manifest_id: string | null;
  extension_name: string | null;
  mutating: boolean;
  available: boolean;
  status: "available" | "disabled" | "unchecked" | "unhealthy" | "adapter_missing";
}

/** Half-open Unicode code point offsets within the saved public message text. */
export interface MessageReferencePointer {
  thread_id: string;
  run_id: string;
  role: "user" | "assistant";
  start: number;
  end: number;
}

/** The saved source is rechecked before the new turn can be accepted. */
export interface ReplyCorrectionInput extends MessageReferencePointer {
  role: "assistant";
  excerpt: string;
}

export interface MessageReferencePart extends MessageReferencePointer {
  type: "message_reference";
  thread_title: string;
  created_at: string;
  excerpt: string;
  /** Server-resolved prose markers on saved assistant quotes. An empty list means literal examples only. */
  citation_markers?: { start: number; end: number; citation_id: string }[];
}

/** A completed correction of the original reply. Offsets belong to the original. */
export interface MessageCorrectionHit {
  run_id: string;
  created_at: string;
  start: number;
  end: number;
  instruction: string;
}

export interface MessageCorrections {
  reference: MessageReferencePart;
  corrections: MessageCorrectionHit[];
}

/** A temporary reading window around a verified excerpt from one saved message. */
export interface MessageReferenceContext {
  reference: MessageReferencePart;
  before: string;
  after: string;
  has_earlier: boolean;
  has_later: boolean;
  /** Half-open Unicode code point offsets within reference.excerpt, scoped to its source run. */
  citation_markers?: { start: number; end: number; citation_id: string }[];
  /** Complete assistant prose markers, with half-open code point offsets in before + reference.excerpt + after. */
  context_markers?: MessageReferencePart["citation_markers"];
}

export interface MessageSearchHit extends MessageReferencePointer {
  created_at: string;
  thread_title: string;
  excerpt: string;
}

/** A workspace bookmark. Its exact text and citation positions come from the original reply. */
export interface SavedPassage extends MessageSearchHit {
  id: string;
  saved_at: string;
  role: "assistant";
  citation_markers?: MessageReferencePart["citation_markers"] | null;
}

export interface SavedPassagePage {
  items: SavedPassage[];
  next_cursor: string | null;
}

export interface ThreadBranchRequest {
  /** Completed reply in the source chat, inclusive. */
  run_id: string;
  /** Reuse this ID when retrying the same user action. */
  request_id: string;
}

export interface ThreadBranchOrigin {
  thread_id: string;
  thread_title?: string | null;
  run_id: string;
  message_id: string;
}

export interface ThreadBranchMessage {
  sequence: number;
  role: "user" | "assistant";
  text: string;
  source_thread_id: string;
  source_run_id: string;
  source_message_id: string;
}

export interface Thread {
  id: string;
  workspace_id: string;
  agent_id: string;
  /** Immutable Agent version selected when the Thread is created. */
  agent_version_id: string;
  title: string;
  /** Optional for older servers; ready includes manually assigned titles. */
  title_status?: "pending" | "generating" | "ready";
  /** Safe, read-only history label until the saved title is ready. */
  display_title?: string;
  context: Record<string, unknown>;
  branch_origin?: ThreadBranchOrigin | null;
  /** Optional while pre-kernel Threads are migrated. */
  context_revision?: number;
  /** Thread-local message sequence; unrelated to per-Run SSE event sequences. */
  last_message_sequence?: number;
  active_compaction_id?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface CreateThreadPayload {
  agent_id: string;
  /** Defaults to the Agent's published version (or current draft for operators). */
  agent_version_id?: string;
  title?: string | null;
  context?: Record<string, unknown>;
}

export interface PendingRequestItem {
  thread_id: string;
  run_id: string;
  kind: "question" | "approval";
  request_id: string;
  task_id?: string;
  requested_at: string;
}

export interface PendingRequestIndex {
  items: PendingRequestItem[];
  total: number;
}

/** Only fetched when an operator asks to see one outstanding request. */
export type PendingRequestPreview = PendingRequestItem & {
  origin_excerpt?: string;
  task_step_title?: string;
} & (
  | { kind: "question"; question: string }
  | {
      kind: "approval";
      title?: string;
      tool?: string;
      approval_labels?: Partial<Record<"zh" | "en", { title: string }>>;
    }
);

export interface Run {
  can_revise_question?: boolean;
  /** A saved, completed chat reply with a branchable transcript. */
  can_branch?: boolean;
  id: string;
  workspace_id: string;
  thread_id: string;
  agent_version_id: string;
  status: RunStatus;
  input: string;
  /** Optional while Runs created before the conversation kernel remain readable. */
  input_message_id?: string;
  output_message_id?: string | null;
  context_assembly_id?: string | null;
  title?: string;
  agent_name?: string;
  task_step_title?: string | null;
  created_at: string;
  completed_at?: string | null;
}

/** Exact text of one completed assistant output, before Markdown rendering. */
export interface ThreadReply {
  thread_id: string;
  run_id: string;
  message_id: string;
  text: string;
}

export interface ThreadDetail {
  thread: Thread;
  messages: ThreadMessage[];
  runs: Run[];
  /** Evidence for the most recent 50 message Runs; older Runs load on demand. */
  failure_events?: ExecutionEvent[];
  citation_events?: ExecutionEvent[];
  /** Compact human decision records for the same recent message Runs. */
  approval_events?: ExecutionEvent[];
  /** Compact Studio context events, containing only references to earlier adjustments. */
  correction_context_events?: ExecutionEvent[];
  input_events?: ExecutionEvent[];
  web_lookup_events?: ExecutionEvent[];
}

export interface ContextAssemblyEntry {
  kind: string;
  label: string;
  source_ref?: string | null;
  source_version?: string | null;
  digest?: string | null;
  token_estimate?: number | null;
  included: boolean;
}

/** Operator-safe trace of the context assembled for one immutable Run version. */
export interface ContextAssembly {
  id: string;
  workspace_id: string;
  thread_id: string;
  run_id: string;
  agent_version_id: string;
  entries: ContextAssemblyEntry[];
  estimated_input_tokens: number;
  effective_budget_tokens: number;
  message_sequence_through: number;
  active_compaction_id?: string | null;
  created_at: string;
}

export interface RequestedToolCall {
  name: string;
  arguments: Record<string, unknown>;
  extension_manifest_id: string;
  ui_block_id: string;
}

export type AttachmentKind = "image" | "document";
export type AttachmentDocumentFormat = "txt" | "markdown" | "pdf" | "docx";

export interface AttachmentDocumentMetadata {
  format: AttachmentDocumentFormat;
  page_count?: number | null;
  extracted_chars: number;
}

/** One occurrence in the attachment's extracted text. PDF pages use the original one-based numbering. */
export interface AttachmentPassage {
  total: number;
  occurrence: number | null;
  start: number | null;
  end: number | null;
  before: string;
  match: string;
  after: string;
  page_start: number | null;
  page_end: number | null;
}

/** A window of the stored extraction, in half-open Unicode code-point offsets. */
export interface AttachmentSourcePage {
  text: string;
  start: number;
  end: number;
  total: number;
}

export interface AttachmentResource {
  id: string;
  workspace_id: string;
  kind: AttachmentKind;
  name: string;
  media_type: string;
  size_bytes: number;
  status: "ready";
  document?: AttachmentDocumentMetadata | null;
  generation?: {
    provider: "openai";
    model: string;
    prompt: string;
    source?: { attachment_id: string; thread_id: string; name: string; sha256: string } | null;
  } | null;
  created_at: string;
  expires_at: string;
}

export interface ExecutionEvent {
  id: string;
  run_id: string;
  sequence: number;
  /** Known event vocabulary plus forward-compatible Runtime adapter events. */
  type: ExecutionEventType | (string & {});
  timestamp: string;
  payload: Record<string, any>;
}

export interface Artifact {
  id: string;
  workspace_id: string;
  thread_id: string;
  source_run_id: string;
  title: string;
  kind: string;
  content_type: "text/markdown" | "text/plain" | "application/json" | "text/html";
  version: number;
  content: string;
  created_at: string;
  updated_at: string;
}

/** Canonical editable Artifact resource returned by the Workspace API. */
export type ArtifactResource = Artifact;

/** Non-persisted streaming projection shown before artifact.updated arrives. */
export type ArtifactProjection = Pick<Artifact, "id" | "title" | "kind" | "version" | "content">
  & Partial<Pick<Artifact, "workspace_id" | "thread_id" | "source_run_id" | "content_type" | "created_at" | "updated_at">>;

export interface UpdateArtifactPayload {
  expected_version: number;
  title?: string;
  content?: string;
}

export type StudioAssistant = Pick<Agent, "id" | "workspace_id" | "is_chat_default" | "name" | "definition">;

export interface BootstrapPayload {
  /** Unmaterialized workspace default. Its reserved ID also scopes the first local draft. */
  default_chat_preview?: StudioAssistant | null;
  workspace: { id: string; name: string; created_at: string };
  agents: Agent[];
  extensions: Extension[];
  tools: ToolCatalogEntry[];
  knowledge_sources: KnowledgeSource[];
  threads: Thread[];
  runs: Run[];
}
