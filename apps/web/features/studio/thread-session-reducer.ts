import type {
  AttachmentPassageMessagePart,
  ArtifactReferenceMessagePart,
  MessageReferencePart,
  CitationReferenceMessagePart,
  AttachmentKind,
  AttachmentResource,
  ExecutionEvent,
  MessagePart,
  Run,
  RunStatus,
  Thread,
  ThreadDetail,
  ThreadMessage,
} from "@alcuin/contracts";

export type ThreadMessagePartShape = MessagePart;
export type ThreadMessageShape = ThreadMessage;
export type ThreadDetailShape = ThreadDetail;

export type ConversationAttachment = {
  id: string;
  kind: AttachmentKind;
  name: string;
  mediaType: string;
  sizeBytes: number;
};

export type ConversationTurn = {
  id: string;
  runId: string | null;
  input: string;
  attachments: ConversationAttachment[];
  passageReference?: AttachmentPassageMessagePart;
  messageReferences?: MessageReferencePart[];
  citationReferences?: CitationReferenceMessagePart[];
  artifactReferences?: ArtifactReferenceMessagePart[];
  assistantText: string;
  events: ExecutionEvent[];
  status: RunStatus | "submitting";
  createdAt: string;
  optimistic: boolean;
};

export type ThreadSessionPhase = "idle" | "loading" | "submitting" | "streaming" | "waiting_for_approval" | "waiting_for_input" | "error";

export type ThreadSessionState = {
  thread: Thread | null;
  turns: ConversationTurn[];
  phase: ThreadSessionPhase;
  activeRunId: string | null;
  error: string | null;
  stop: { runId: string; pending: boolean; error: string | null } | null;
};

export const initialThreadSessionState: ThreadSessionState = {
  thread: null,
  turns: [],
  phase: "idle",
  activeRunId: null,
  error: null,
  stop: null,
};

export type ThreadSessionAction =
  | { type: "reset" }
  | { type: "hydrate.started"; threadId: string }
  | { type: "hydrate.completed"; detail: ThreadDetailShape; latestRunEvents?: ExecutionEvent[]; latestRunStatus?: RunStatus; latestRunId?: string }
  | { type: "hydrate.failed"; message: string }
  | { type: "turn.submitted"; turn: ConversationTurn }
  | { type: "thread.created"; thread: Thread }
  | { type: "run.created"; optimisticId: string; run: Run }
  | { type: "references.hydrated"; threadId: string; runId: string; message: ThreadMessage }
  | { type: "events.appended"; runId: string; events: ExecutionEvent[] }
  | { type: "run.settled"; runId: string; status: RunStatus }
  | { type: "run.connection_failed"; runId: string; message: string }
  | { type: "stop.requested"; runId: string }
  | { type: "stop.failed"; runId: string }
  | { type: "stop.disconnected"; runId: string }
  | { type: "turn.failed"; optimisticId: string; message: string };

export function threadSessionReducer(
  state: ThreadSessionState,
  action: ThreadSessionAction,
): ThreadSessionState {
  switch (action.type) {
    case "reset":
      return initialThreadSessionState;
    case "hydrate.started":
      if (state.thread?.id !== action.threadId) {
        return {
          ...initialThreadSessionState,
          phase: "loading",
        };
      }
      return {
        ...state,
        phase: "loading",
        activeRunId: null,
        error: null,
      };
    case "hydrate.completed":
      return {
        thread: action.detail.thread,
        stop: action.latestRunStatus === "cancel_requested" && action.latestRunId ? { runId: action.latestRunId, pending: true, error: null } : null,
        turns: turnsFromThreadDetail(action.detail, action.latestRunEvents),
        phase: action.latestRunStatus === "queued" || action.latestRunStatus === "running" || action.latestRunStatus === "cancel_requested"
          ? "streaming"
          : action.latestRunStatus === "waiting_for_approval"
            ? "waiting_for_approval"
            : action.latestRunStatus === "waiting_for_input"
              ? "waiting_for_input"
            : "idle",
        activeRunId: action.latestRunStatus === "queued"
          || action.latestRunStatus === "running"
          || action.latestRunStatus === "cancel_requested"
          || action.latestRunStatus === "waiting_for_approval"
          || action.latestRunStatus === "waiting_for_input"
          ? action.latestRunId ?? null
          : null,
        error: null,
      };
    case "hydrate.failed":
      return { ...state, phase: "error", error: action.message };
    case "turn.submitted":
      return {
        ...state,
        turns: [...state.turns, action.turn],
        stop: null,
        phase: "submitting",
        activeRunId: null,
        error: null,
      };
    case "thread.created":
      return { ...state, thread: action.thread };
    case "references.hydrated": {
      if (state.thread?.id !== action.threadId || action.message.thread_id !== action.threadId
        || action.message.run_id !== action.runId || action.message.role !== "user") return state;
      const references = artifactReferencesFromMessage(action.message);
      return { ...state, turns: state.turns.map((turn) => turn.runId === action.runId
        ? { ...turn, artifactReferences: references, passageReference: passageFromMessage(action.message), messageReferences: messageReferencesFromMessage(action.message), citationReferences: citationsFromMessage(action.message) } : turn) };
    }
    case "run.created":
      return {
        ...state,
        turns: state.turns.map((turn) => turn.id === action.optimisticId ? {
          ...turn,
          id: action.run.id,
          runId: action.run.id,
          status: action.run.status,
        } : turn),
        phase: "streaming",
        activeRunId: action.run.id,
      };
    case "events.appended": {
      let changed = false;
      const turns = state.turns.map((turn) => {
        if (turn.runId !== action.runId) return turn;
        const next = appendEvents(turn, action.events);
        changed ||= next !== turn;
        return next;
      });
      const latest = action.events.filter((event) => event.run_id === action.runId && ["run.cancel_requested", "run.cancelled", "run.completed", "run.failed"].includes(event.type)).sort((left, right) => left.sequence - right.sequence).at(-1);
      const next = changed ? { ...state, turns } : state;
      if (latest) return threadSessionReducer(next, { type: "run.settled", runId: action.runId, status: latest.type.slice(4) as RunStatus });
      return next;
    }
    case "run.settled": {
      const currentStatus = state.turns.find((turn) => turn.runId === action.runId)?.status;
      if (currentStatus === "cancelled" && action.status !== "cancelled") return state;
      if (currentStatus && ["completed", "failed"].includes(currentStatus) && !["completed", "failed"].includes(action.status)) return state;
      if (currentStatus === "cancel_requested" && ["queued", "running", "waiting_for_approval", "waiting_for_input"].includes(action.status)) return state;
      const isActiveRun = state.activeRunId === action.runId;
      return {
        ...state,
        stop: isActiveRun ? action.status === "cancel_requested" ? { runId: action.runId, pending: true, error: null } : ["completed", "failed", "cancelled"].includes(action.status) ? null : state.stop : state.stop,
        turns: state.turns.map((turn) => turn.runId === action.runId ? {
          ...turn,
          status: action.status,
          optimistic: false,
        } : turn),
        phase: isActiveRun
          ? action.status === "failed"
            ? "error"
            : action.status === "waiting_for_approval"
              ? "waiting_for_approval"
              : action.status === "waiting_for_input"
                ? "waiting_for_input"
              : action.status === "queued" || action.status === "running" || action.status === "cancel_requested"
                ? "streaming"
                : "idle"
          : state.phase,
        activeRunId: isActiveRun
          ? action.status === "queued"
            || action.status === "running"
            || action.status === "cancel_requested"
            || action.status === "waiting_for_approval"
            || action.status === "waiting_for_input"
            ? action.runId
            : null
          : state.activeRunId,
        error: isActiveRun && action.status !== "failed" ? null : state.error,
      };
    }
    case "run.connection_failed":
      if (state.activeRunId !== action.runId) return state;
      return {
        ...state,
        phase: "streaming",
        error: action.message,
      };
    case "stop.requested":
      return state.activeRunId === action.runId ? { ...state, stop: { runId: action.runId, pending: true, error: null } } : state;
    case "stop.failed":
      if (state.turns.some((turn) => turn.runId === action.runId && ["cancel_requested", "cancelled"].includes(turn.status))) return state;
      return state.activeRunId === action.runId ? { ...state, stop: { runId: action.runId, pending: false, error: "Stop is not confirmed. Try again." } } : state;
    case "stop.disconnected":
      return state.activeRunId === action.runId ? { ...state, stop: { runId: action.runId, pending: false, error: "Connection lost while stopping. Retry to check the result." } } : state;
    case "turn.failed":
      return {
        ...state,
        turns: state.turns.filter((turn) => turn.id !== action.optimisticId),
        phase: "error",
        activeRunId: null,
        error: action.message,
      };
  }
}

export function isCurrentSubmissionScope(
  captured: { agentId: string | undefined; threadId: string | null },
  current: { agentId: string | undefined; threadId: string | null },
  mounted: boolean,
  targetThreadId: string | null,
): boolean {
  return mounted && captured === current
    && (!current.threadId || !targetThreadId || current.threadId === targetThreadId);
}

export function optimisticTurn(
  id: string,
  input: string,
  attachments: AttachmentResource[],
  references: ArtifactReferenceMessagePart[] = [],
  citations: CitationReferenceMessagePart[] = [],
  passageReference?: AttachmentPassageMessagePart,
  messages: MessageReferencePart[] = [],
): ConversationTurn {
  return {
    id,
    runId: null,
    input,
    passageReference: passageReference && { ...passageReference },
    messageReferences: messages,
    citationReferences: citations,
    artifactReferences: references.map((reference) => ({ ...reference })),
    attachments: attachments.map((attachment) => ({
      id: attachment.id,
      kind: attachment.kind,
      name: attachment.name,
      mediaType: attachment.media_type,
      sizeBytes: attachment.size_bytes,
    })),
    assistantText: "",
    events: [],
    status: "submitting",
    createdAt: new Date().toISOString(),
    optimistic: true,
  };
}

export function turnsFromThreadDetail(
  detail: ThreadDetailShape,
  latestRunEvents: ExecutionEvent[] = [],
): ConversationTurn[] {
  const messages = [...detail.messages].sort((left, right) => left.sequence - right.sequence);
  const messageById = new Map(messages.map((message) => [message.id, message]));
  const messagesByRun = new Map<string, ThreadMessageShape[]>();
  for (const message of messages) {
    if (!message.run_id) continue;
    const current = messagesByRun.get(message.run_id) ?? [];
    current.push(message);
    messagesByRun.set(message.run_id, current);
  }

  const orderedRuns = [...detail.runs].sort((left, right) =>
    Date.parse(left.created_at) - Date.parse(right.created_at));
  const knownRunIds = new Set(orderedRuns.map((run) => run.id));
  const citationsByRun = new Map<string, ExecutionEvent[]>();
  for (const event of detail.citation_events ?? []) {
    if (event.type !== "citation.created" || !knownRunIds.has(event.run_id)) continue;
    const citations = citationsByRun.get(event.run_id) ?? [];
    citations.push(event);
    citationsByRun.set(event.run_id, citations);
  }
  for (const event of detail.approval_events ?? []) {
    if (!["approval.required", "approval.decided", "tool.completed"].includes(event.type) || !knownRunIds.has(event.run_id)) continue;
    const records = citationsByRun.get(event.run_id) ?? [];
    records.push(event);
    citationsByRun.set(event.run_id, records);
  }
  const latestRunId = orderedRuns.at(-1)?.id;
  for (const event of detail.input_events ?? []) {
    if (!["input.required", "input.answered"].includes(event.type) || !knownRunIds.has(event.run_id)) continue;
    const records = citationsByRun.get(event.run_id) ?? [];
    records.push(event);
    citationsByRun.set(event.run_id, records);
  }
  const turns = orderedRuns.map((run) => {
    const runMessages = messagesByRun.get(run.id) ?? [];
    const inputMessageId = (run as Run & { input_message_id?: string | null }).input_message_id;
    const outputMessageId = (run as Run & { output_message_id?: string | null }).output_message_id;
    const userMessage = (inputMessageId ? messageById.get(inputMessageId) : undefined)
      ?? runMessages.find((message) => message.role === "user");
    const assistantMessage = (outputMessageId ? messageById.get(outputMessageId) : undefined)
      ?? [...runMessages].reverse().find((message) => message.role === "assistant");
    return turnFromMessages(
      run,
      userMessage,
      assistantMessage,
      mergeRunEvents(run.id, citationsByRun.get(run.id) ?? [], run.id === latestRunId ? latestRunEvents : []),
    );
  });

  for (const [runId, runMessages] of messagesByRun) {
    if (knownRunIds.has(runId)) continue;
    const userMessage = runMessages.find((message) => message.role === "user");
    const assistantMessage = [...runMessages].reverse().find((message) => message.role === "assistant");
    turns.push({
      id: runId,
      runId,
      input: textFromMessage(userMessage),
      attachments: attachmentsFromMessage(userMessage),
      artifactReferences: artifactReferencesFromMessage(userMessage),
      passageReference: passageFromMessage(userMessage),
      messageReferences: messageReferencesFromMessage(userMessage),
      citationReferences: citationsFromMessage(userMessage),
      assistantText: textFromMessage(assistantMessage),
      events: [],
      status: assistantMessage?.status === "cancelled" ? "cancelled" : assistantMessage?.status === "failed" ? "failed" : "completed",
      createdAt: userMessage?.created_at ?? assistantMessage?.created_at ?? detail.thread.created_at,
      optimistic: false,
    });
  }
  return turns.sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
}

function turnFromMessages(
  run: Run,
  userMessage: ThreadMessageShape | undefined,
  assistantMessage: ThreadMessageShape | undefined,
  events: ExecutionEvent[],
): ConversationTurn {
  return {
    id: run.id,
    runId: run.id,
    input: textFromMessage(userMessage) || run.input,
    attachments: attachmentsFromMessage(userMessage),
    artifactReferences: artifactReferencesFromMessage(userMessage),
    passageReference: passageFromMessage(userMessage),
    messageReferences: messageReferencesFromMessage(userMessage),
    citationReferences: citationsFromMessage(userMessage),
    assistantText: assistantTextFromEvents(events) || textFromMessage(assistantMessage),
    events,
    status: run.status,
    createdAt: userMessage?.created_at ?? run.created_at,
    optimistic: false,
  };
}

function textFromMessage(message: ThreadMessageShape | undefined): string {
  if (!message) return "";
  return message.parts
    .filter((part): part is Extract<ThreadMessagePartShape, { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("");
}

function attachmentsFromMessage(message: ThreadMessageShape | undefined): ConversationAttachment[] {
  if (!message) return [];
  return message.parts
    .filter((part): part is Extract<ThreadMessagePartShape, { type: "attachment" }> => part.type === "attachment")
    .map((part) => ({
      id: part.attachment_id,
      kind: part.kind,
      name: part.name,
      mediaType: part.media_type,
      sizeBytes: part.size_bytes,
    }));
}

function passageFromMessage(message: ThreadMessageShape | undefined) {
  const passage = message?.parts.find((part): part is AttachmentPassageMessagePart => part.type === "attachment_passage");
  return passage && { ...passage };
}

function messageReferencesFromMessage(message: ThreadMessageShape | undefined) {
  return (message?.parts ?? []).filter((part): part is MessageReferencePart => part.type === "message_reference");
}

function citationsFromMessage(message: ThreadMessageShape | undefined) {
  return (message?.parts ?? []).filter((part): part is CitationReferenceMessagePart => part.type === "citation_reference");
}

function artifactReferencesFromMessage(message: ThreadMessageShape | undefined): ArtifactReferenceMessagePart[] {
  return (message?.parts ?? [])
    .filter((part): part is ArtifactReferenceMessagePart => part.type === "artifact_reference")
    .map((part) => ({ ...part }));
}

function appendEvents(turn: ConversationTurn, nextEvents: ExecutionEvent[]): ConversationTurn {
  if (nextEvents.length === 0) return turn;
  const incoming = nextEvents.filter((event) => event.run_id === turn.runId);
  if (incoming.length === 0) return turn;

  // The live stream is normally already ordered. Replay and corrections still
  // use the sequence merge below, including its last-write-wins semantics.
  let lastSequence = turn.events.at(-1)?.sequence ?? -Infinity;
  const orderedAppend = incoming.every((event) => {
    const follows = event.sequence > lastSequence;
    lastSequence = event.sequence;
    return follows;
  });
  const events = orderedAppend
    ? [...turn.events, ...incoming]
    : mergeRunEvents(turn.runId, turn.events, incoming);
  if (events.length === turn.events.length && events.every((event, index) => event === turn.events[index])) {
    return turn;
  }
  const assistantText = orderedAppend
    ? assistantTextFromEvents(turn.events) + assistantTextFromEvents(incoming)
    : assistantTextFromEvents(events);
  assistantTextCache.set(events, assistantText);
  return {
    ...turn,
    events,
    assistantText: assistantText || turn.assistantText,
  };
}

function mergeRunEvents(runId: string | null, ...batches: ExecutionEvent[][]): ExecutionEvent[] {
  const bySequence = new Map<number, ExecutionEvent>();
  for (const batch of batches) for (const event of batch) {
    if (event.run_id === runId) bySequence.set(event.sequence, event);
  }
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

// Event arrays are immutable reducer snapshots; weak keys let old snapshots
// be collected while avoiding a full answer projection on every streamed delta.
const assistantTextCache = new WeakMap<ExecutionEvent[], string>();

function assistantTextFromEvents(events: ExecutionEvent[]): string {
  const cached = assistantTextCache.get(events);
  if (cached !== undefined) return cached;
  const text = events
    .filter((event) => event.type === "message.delta")
    .map((event) => String(event.payload.delta ?? ""))
    .join("");
  assistantTextCache.set(events, text);
  return text;
}
