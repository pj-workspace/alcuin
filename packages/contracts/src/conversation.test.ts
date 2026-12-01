import type {
  ContextAssembly,
  MessagePart,
  MessageReferencePart,
  MessageReferencePointer,
  MessageSearchHit,
  ThreadDetail,
  ThreadMessage,
} from "./index";

const selectedMessage = {
  thread_id: "thr_source", run_id: "run_source", role: "assistant", start: 7, end: 10,
} satisfies MessageReferencePointer;

const searchHit = {
  ...selectedMessage, thread_title: "History", created_at: "2026-12-02T05:00:00Z", excerpt: "…🚀选中…",
} satisfies MessageSearchHit;

const quotedMessage = {
  ...searchHit, type: "message_reference", excerpt: "🚀选中",
} satisfies MessageReferencePart;

const parts = [
  quotedMessage,
  { type: "text", text: "Review the attached report." },
  {
    type: "attachment",
    attachment_id: "att_report",
    kind: "document",
    name: "report.pdf",
    media_type: "application/pdf",
    size_bytes: 48_120,
  },
] satisfies MessagePart[];

const message = {
  id: "msg_user_1",
  workspace_id: "ws_test",
  thread_id: "thr_test",
  run_id: "run_test",
  agent_version_id: "agv_test",
  sequence: 1,
  role: "user",
  status: "completed",
  parts,
  created_at: "2026-08-29T00:00:00Z",
  completed_at: "2026-08-29T00:00:00Z",
} satisfies ThreadMessage;

const detail = {
  thread: {
    id: "thr_test",
    workspace_id: "ws_test",
    agent_id: "agt_test",
    agent_version_id: "agv_test",
    title: "Contract test",
    context: {},
    context_revision: 1,
    last_message_sequence: 1,
    active_compaction_id: null,
    created_at: "2026-08-29T00:00:00Z",
    updated_at: "2026-08-29T00:00:00Z",
  },
  messages: [message],
  runs: [],
} satisfies ThreadDetail;

const assembly = {
  id: "ctx_test",
  workspace_id: "ws_test",
  thread_id: "thr_test",
  run_id: "run_test",
  agent_version_id: "agv_test",
  entries: [{ kind: "agent_instructions", label: "Agent instructions", included: true }],
  estimated_input_tokens: 128,
  effective_budget_tokens: 8_192,
  message_sequence_through: 1,
  active_compaction_id: null,
  created_at: "2026-08-29T00:00:00Z",
} satisfies ContextAssembly;

void detail;
void assembly;
