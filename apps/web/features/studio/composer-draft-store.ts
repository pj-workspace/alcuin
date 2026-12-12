import type { MessageCorrectionHit, MessageCorrections, MessageReferencePart, MessageReferencePointer, ArtifactReferenceMessagePart, ArtifactSelection, AttachmentPassageMessagePart, AttachmentPassagePointer, CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";
import type { ReasoningEffort } from "@alcuin/sdk";
import { stillCorrects } from "./cross-chat-correction.ts";
import { savedAnswer } from "./citations/citation-model.ts";
import { toggleVoiceHighlight, type ParkedVoiceTranscript, type VoiceCallReview } from "./media/voice-excerpt.ts";

export type SavedPassage = AttachmentPassagePointer & { name: string };

let nextExcerptRowId = 0;

export interface DraftMessageReference {
  /** A draft row stays mounted while its verified source range changes. */
  rowId: number;
  pointer: MessageReferencePointer;
  snapshot: MessageReferencePart | null;
  failure: "temporary" | "unavailable" | null;
}

export function messagePointer({ thread_id, run_id, role, start, end }: MessageReferencePointer): MessageReferencePointer {
  return { thread_id, run_id, role, start, end };
}

export function messagePointerKey(pointer: MessageReferencePointer) {
  return JSON.stringify(messagePointer(pointer));
}

function restoredMessages(value: unknown): DraftMessageReference[] {
  if (!Array.isArray(value)) return [];
  const items: DraftMessageReference[] = [];
  for (const p of value.slice(0, 4)) {
    if (!p || typeof p.thread_id !== "string" || typeof p.run_id !== "string" ||
        !["user", "assistant"].includes(p.role) || !Number.isSafeInteger(p.start) ||
        !Number.isSafeInteger(p.end) || p.start < 0 || p.end <= p.start || p.end - p.start > 1200) continue;
    if (!items.some(item => messagePointerKey(item.pointer) === messagePointerKey(p))) {
      items.push({ rowId: ++nextExcerptRowId, pointer: messagePointer(p), snapshot: null, failure: null });
    }
  }
  return items;
}

export interface DraftCitation {
  pointer: CitationReferencePointer;
  snapshot: CitationReferenceMessagePart | null;
  failed: boolean;
}

export function sameCitation(a: CitationReferencePointer, b: CitationReferencePointer) {
  return a.run_id === b.run_id && a.event_id === b.event_id;
}

function restoredCitations(value: unknown): DraftCitation[] {
  if (!Array.isArray(value)) return [];
  const items: DraftCitation[] = [];
  for (const candidate of value.slice(0, 4)) {
    if (typeof candidate?.run_id !== "string" || !candidate.run_id || typeof candidate.event_id !== "string" || !candidate.event_id) continue;
    if (!items.some(item => sameCitation(item.pointer, candidate))) {
      items.push({ pointer: { run_id: candidate.run_id, event_id: candidate.event_id }, snapshot: null, failed: false });
    }
  }
  return items;
}

export function samePassage(a: AttachmentPassagePointer, b: AttachmentPassagePointer) {
  return a.attachment_id === b.attachment_id && a.start === b.start && a.end === b.end;
}

export function canStagePassage(current: AttachmentPassagePointer | null, next: AttachmentPassagePointer,
  replacing?: AttachmentPassagePointer) {
  if (replacing) return current !== null && samePassage(current, replacing);
  return current === null || samePassage(current, next);
}

function savedPassage(value: unknown): SavedPassage | null {
  if (!value || typeof value !== "object") return null;
  const { attachment_id, name, start, end } = value as Partial<SavedPassage>;
  if (typeof attachment_id !== "string" || !attachment_id || typeof name !== "string" ||
    typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) || start < 0 || end <= start) return null;
  return { attachment_id, name, start, end };
}

export type WebSourceDraft = { query: string; editing: string | null };

function restoreWebSource(value: unknown): WebSourceDraft | null {
  if (!value || typeof value !== "object" || !("query" in value) || typeof value.query !== "string" ||
    !("editing" in value) || (value.editing !== null && typeof value.editing !== "string")) return null;
  return value.query || value.editing !== null ? { query: value.query, editing: value.editing } : null;
}

export type GuidanceTarget = { taskId: string; stepId: string };

function restoredGuidanceTarget(value: unknown): GuidanceTarget | null {
  if (value == null) return null;
  // An incomplete destination must remain unresolved until the user clears or replaces it.
  // Returning null would silently route the instruction as an untargeted message.
  const target = typeof value === "object" ? value as Partial<GuidanceTarget> : {};
  return {
    taskId: typeof target.taskId === "string" && target.taskId.trim() ? target.taskId : "",
    stepId: typeof target.stepId === "string" && target.stepId.trim() ? target.stepId : "",
  };
}

export type QuestionRevision = { runId: string; originalText: string };

function questionSource(value: unknown): QuestionRevision | null {
  if (!value || typeof value !== "object" || !("runId" in value) || typeof value.runId !== "string" ||
    !value.runId.trim() || !("originalText" in value) || typeof value.originalText !== "string") return null;
  // The chip needs a preview only. The editable copy lives in draft.text.
  return { runId: value.runId, originalText: Array.from(value.originalText.slice(0, 480)).slice(0, 240).join("") };
}

type ModelSelection = { provider: string; model: string };

function restoredModelSelection(value: unknown): ModelSelection | null {
  if (!value || typeof value !== "object") return null;
  if (!("provider" in value) || typeof value.provider !== "string" || !value.provider.trim()) return null;
  if (!("model" in value) || typeof value.model !== "string" || !value.model.trim()) return null;
  return { provider: value.provider, model: value.model };
}

function restoredEffort(value: unknown): ReasoningEffort | null {
  return value === "none" || value === "low" || value === "medium" || value === "high"
    || value === "xhigh" || value === "max" ? value : null;
}

export interface ComposerDraft {
  /** In-memory only. Creating a Run may outlive a visit to its conversation. */
  pendingFollowup?: number;
  modelSelection: ModelSelection | null;
  reasoningEffort: ReasoningEffort | null;
  guidanceTarget: GuidanceTarget | null;
  questionRevision: QuestionRevision | null;
  webSource: WebSourceDraft | null;
  citations: DraftCitation[];
  passagePointer: SavedPassage | null;
  passage: AttachmentPassageMessagePart | null;
  messages: DraftMessageReference[];
  text: string;
  revision: number;
  mode: "chat" | "plan";
  voice: File | null;
  voiceTranscribed: boolean;
  voiceReviews: ParkedVoiceTranscript[];
  reference: ArtifactReferenceMessagePart | null;
  missingPointers: SourcePointer[];
  missingSources: string[];
  attachmentNames: string[];
  memoryOnly: boolean;
}

const composerPrefix = "alcuin:composer:v1:";
const legacyPrefix = "alcuin:citation-draft:v1:";

function legacyDraftKey(key: string) {
  return key.startsWith(composerPrefix) ? legacyPrefix + key.slice(composerPrefix.length) : null;
}

export type DraftSelection = { start: number; end: number; direction: "forward" | "backward" | "none"; length: number };

export function composerDraftKey(workspaceId: string, agentId: string, threadId: string | null): string {
  return composerPrefix + JSON.stringify([workspaceId, agentId, threadId]);
}

export function draftThreadId(key: string): string | null {
  if (!key.startsWith(composerPrefix)) return null;
  try {
    const parts = JSON.parse(key.slice(composerPrefix.length));
    return Array.isArray(parts) && typeof parts[2] === "string" ? parts[2] : null;
  } catch { return null; }
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = {
  modelSelection: null, reasoningEffort: null, guidanceTarget: null,
  questionRevision: null, webSource: null, passagePointer: null, passage: null, text: "", revision: 0, mode: "chat", voice: null, voiceTranscribed: false, reference: null,
  citations: [], messages: [], voiceReviews: [], missingPointers: [], missingSources: [], attachmentNames: [], memoryOnly: false,
};

export type AttachmentIdentity = { name: string; attachment_id?: string; sha256?: string };
export type SourcePointer =
  | ({ kind: "file" } & AttachmentIdentity)
  | { kind: "unknown"; name: string }
  | { kind: "artifact"; name: string; artifact_id: string; version: number; selection?: ArtifactSelection | null };

type ActiveFile = { file: AttachmentIdentity; order?: number; matched: boolean };
type ModelControls = Pick<ComposerDraft, "modelSelection" | "reasoningEffort">;

type Entry = ComposerDraft & {
  parkedQuestionDraft?: string;
  parkedModelControls?: ModelControls;
  activeFiles?: ActiveFile[];
  missingOrder?: number[];
  referenceOrder?: number;
};

function filePointer(file: AttachmentIdentity): Extract<SourcePointer, { kind: "file" }> {
  return { kind: "file", name: file.name,
    ...(file.attachment_id ? { attachment_id: file.attachment_id } : {}),
    ...(file.sha256 ? { sha256: file.sha256 } : {}) };
}

function sameFile(a: AttachmentIdentity, b: AttachmentIdentity) {
  return a.name === b.name && a.attachment_id === b.attachment_id && a.sha256 === b.sha256;
}

function readPointer(value: unknown): SourcePointer | null {
  // Original drafts recorded names without source identity; only dismissal can resolve them.
  if (typeof value === "string") return { kind: "unknown", name: value };
  if (!value || typeof value !== "object" || !("name" in value) || typeof value.name !== "string" || !("kind" in value)) return null;
  if (value.kind === "unknown") return { kind: value.kind, name: value.name };
  if (value.kind === "file") {
    const attachmentId = "attachment_id" in value ? value.attachment_id : undefined;
    const hash = "sha256" in value ? value.sha256 : undefined;
    if ((attachmentId !== undefined && typeof attachmentId !== "string") ||
      (hash !== undefined && typeof hash !== "string")) return null;
    return filePointer({ name: value.name, attachment_id: attachmentId, sha256: hash });
  }
  if (value.kind === "artifact" && "artifact_id" in value && typeof value.artifact_id === "string"
    && "version" in value && typeof value.version === "number" && Number.isSafeInteger(value.version)) {
    const source = { kind: value.kind, name: value.name, artifact_id: value.artifact_id, version: value.version } as const;
    if (!("selection" in value)) return source;
    const selection = value.selection;
    if (selection && typeof selection === "object" && "start" in selection && "end" in selection &&
      typeof selection.start === "number" && Number.isSafeInteger(selection.start) &&
      typeof selection.end === "number" && Number.isSafeInteger(selection.end)) {
      return { ...source, selection: { start: selection.start, end: selection.end } };
    }
    // Keep the unresolved passage visible even when its persisted offsets are malformed.
    return { ...source, selection: null };
  }
  return null;
}

function missing(pointers: SourcePointer[]) {
  return { missingSources: pointers.map((source) => source.name), missingPointers: pointers };
}

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function createComposerDraftStore(getStorage: () => DraftStorage | null = () =>
  typeof window === "undefined" ? null : window.sessionStorage) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  let revision = 0;

  function read(key: string): Entry {
    const cached = entries.get(key);
    if (cached) return cached;
    let draft: Entry = EMPTY_COMPOSER_DRAFT;
    try {
      const storage = getStorage();
      const current = storage?.getItem(key);
      const legacy = current == null ? legacyDraftKey(key) : null;
      const raw = current ?? (legacy ? storage?.getItem(legacy) : null);
      if (raw) {
        const parsed = JSON.parse(raw);
        const data = legacy ? { mode: "chat", sources: [], ...parsed } : parsed;
        if (typeof data?.text === "string" && (data.mode === "chat" || data.mode === "plan")
          && Array.isArray(data.sources)) {
          const pointers: (SourcePointer | null)[] = data.sources.map(readPointer);
          if (pointers.some((source) => source === null)) throw new Error("Invalid saved source");
          draft = { ...EMPTY_COMPOSER_DRAFT, guidanceTarget: restoredGuidanceTarget(data.guidanceTarget),
            modelSelection: restoredModelSelection(data.modelSelection), reasoningEffort: restoredEffort(data.reasoningEffort), webSource: data.mode === "chat" ? restoreWebSource(data.webSource) : null, citations: restoredCitations(data.citations), messages: restoredMessages(data.messages), passagePointer: savedPassage(data.passage), revision: ++revision, text: data.text, mode: data.mode, missingOrder: pointers.map((_, index) => index), ...missing(pointers.filter((source) => source !== null)) };
          const source = questionSource(data.questionRevision);
          if (source && data.mode === "chat" && typeof data.parkedQuestionDraft === "string") {
            const controls = data.parkedModelControls;
            draft = {
              ...draft, questionRevision: source, parkedQuestionDraft: data.parkedQuestionDraft,
              parkedModelControls: controls && typeof controls === "object" ? {
                modelSelection: restoredModelSelection(controls.modelSelection),
                reasoningEffort: restoredEffort(controls.reasoningEffort),
              } : undefined,
            };
          }
          if (legacy) return save(key, draft);
        }
      }
    } catch { /* Draft edits still work if the browser refuses storage. */ }
    entries.set(key, draft);
    return draft;
  }

  function save(key: string, draft: Entry, requireStorage = false) {
    const slots = draft.missingPointers.map((pointer, i) => ({ pointer, order: draft.missingOrder?.[i] }));
    for (const active of draft.activeFiles ?? []) slots.push({ pointer: filePointer(active.file), order: active.order });
    if (draft.reference) slots.push({ pointer: { kind: "artifact", name: draft.reference.title,
      artifact_id: draft.reference.artifact_id, version: draft.reference.version,
      ...(draft.reference.selection ? { selection: { start: draft.reference.selection.start, end: draft.reference.selection.end } } : {}),
    }, order: draft.referenceOrder });
    slots.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
    const sources = slots.map((slot) => slot.pointer);
    let memoryOnly = false;
    let persisted = false;
    try {
      const storage = getStorage();
      if (!storage) throw new Error("Storage unavailable");
      const legacy = legacyDraftKey(key);
      if (!draft.modelSelection && !draft.reasoningEffort && !draft.text && !draft.guidanceTarget && !draft.questionRevision && !draft.webSource && !draft.passagePointer && !draft.citations.length && !draft.messages.length && !sources.length && draft.mode === "chat") {
        // Delete the fallback first so clearing the current key cannot uncover an older draft.
        if (legacy) storage.removeItem(legacy);
        storage.removeItem(key);
      } else {
        storage.setItem(key, JSON.stringify({ text: draft.text, guidanceTarget: draft.guidanceTarget ?? undefined,
          modelSelection: draft.modelSelection ?? undefined, reasoningEffort: draft.reasoningEffort ?? undefined, questionRevision: draft.questionRevision ?? undefined, parkedQuestionDraft: draft.parkedQuestionDraft, parkedModelControls: draft.parkedModelControls, webSource: draft.webSource ?? undefined, mode: draft.mode, sources, messages: draft.messages.length ? draft.messages.map(item => item.pointer) : undefined, passage: draft.passagePointer ?? undefined,
          citations: draft.citations.length ? draft.citations.map(({ pointer: { run_id, event_id } }) => ({ run_id, event_id })) : undefined }));
        persisted = true;
        if (legacy) storage.removeItem(legacy);
      }
    } catch (error) {
      // A failed legacy cleanup cannot roll back a successful setItem.
      if (requireStorage && !persisted) throw error;
      memoryOnly = !requireStorage;
    }
    const saved = draft.memoryOnly === memoryOnly ? draft : { ...draft, memoryOnly };
    entries.set(key, saved);
    return saved;
  }

  function publish() { listeners.forEach((listener) => listener()); }
  function update(key: string, patch: Partial<Entry>, kind: "edit" | "memory" | "resolution" | "correction" = "edit") {
    const current = read(key);
    const next = { ...current, ...patch };
    // Any source edits during a revision invalidate the submitted snapshot as well.
    if (kind !== "resolution" && current.questionRevision && patch.revision === undefined) next.revision = ++revision;
    if (kind === "memory") entries.set(key, next);
    else if (kind === "correction") {
      try { save(key, next, true); } catch { return false; }
    } else save(key, next);
    publish();
    return true;
  }

  function setAttachments(key: string, files: AttachmentIdentity[]) {
    const current = read(key);
    const previous = [...(current.activeFiles ?? [])];
    if (files.length === previous.length && files.every((file, i) => sameFile(file, previous[i].file))) return;
    const pointers = [...current.missingPointers];
    const orders = [...(current.missingOrder ?? [])];
    // Reserve unchanged entries first, even when another same-named upload has just completed.
    const retained = files.map((file) => {
      const index = previous.findIndex((old) => sameFile(old.file, file));
      return index >= 0 ? previous.splice(index, 1)[0] : undefined;
    });
    const activeFiles: ActiveFile[] = files.map((input, i) => {
      const file = filePointer(input);
      let old = retained[i];
      if (!old) {
        const index = previous.findIndex(({ file: prior }) => prior.name === file.name &&
          (!prior.attachment_id || prior.attachment_id === file.attachment_id) && (!prior.sha256 || prior.sha256 === file.sha256));
        if (index >= 0) old = previous.splice(index, 1)[0];
      }
      return old?.matched ? { ...old, file } : { file, matched: false };
    });
    // Match the whole queue by ID before using a digest shared by several uploads.
    const matchers: ((source: AttachmentIdentity, file: AttachmentIdentity) => boolean)[] = [
      (source, file) => !!file.attachment_id && source.attachment_id === file.attachment_id,
      (source, file) => !!file.sha256 && source.sha256 === file.sha256,
      (source, file) => !source.attachment_id && !source.sha256 && source.name === file.name,
    ];
    for (const matches of matchers) {
      for (const active of activeFiles) {
        if (active.matched) continue;
        const index = pointers.findIndex((source) => source.kind === "file" && matches(source, active.file));
        if (index < 0) continue;
        const [source] = pointers.splice(index, 1);
        const [order] = orders.splice(index, 1);
        active.matched = true;
        if (source.kind === "file" && (source.attachment_id || source.sha256)) active.order = order;
      }
    }
    update(key, { activeFiles, attachmentNames: files.map((file) => file.name), missingOrder: orders, ...missing(pointers) });
  }

  // Validate against the latest draft and publish once, including when a pending
  // reference is repaired. A failed group must leave every row untouched.
  function stageVerifiedMessages(key: string, snapshots: readonly MessageReferencePart[]) {
    if (!snapshots.length || snapshots.length > 4) return "invalid";
    const current = read(key).messages;
    const messages = current.slice();
    let changed = false;
    for (const snapshot of snapshots) {
      const [row] = restoredMessages([snapshot]);
      if (!row || snapshot.type !== "message_reference" || !snapshot.excerpt.trim() ||
          Array.from(snapshot.excerpt).length !== snapshot.end - snapshot.start ||
          !Number.isFinite(Date.parse(snapshot.created_at))) return "invalid";
      const source = messagePointerKey(row.pointer);
      const index = messages.findIndex(item => messagePointerKey(item.pointer) === source);
      if (index < 0) {
        if (messages.length >= 4) return "full";
        messages.push({ ...row, snapshot });
      } else {
        if (messages[index]!.snapshot?.excerpt === snapshot.excerpt) continue;
        messages[index] = { ...messages[index]!, snapshot, failure: null };
      }
      changed = true;
    }
    if (changed) update(key, { messages }, messages.length > current.length ? "edit" : "resolution");
    return "ready";
  }

  function finishText(key: string, current: Entry) {
    update(key, {
      ...(current.questionRevision ? { citations: [], messages: [] } : {}),
      ...current.parkedModelControls, parkedModelControls: undefined,
      text: current.parkedQuestionDraft ?? "", parkedQuestionDraft: undefined,
      questionRevision: null, guidanceTarget: null, revision: ++revision,
    });
  }

  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setGuidanceTarget(key: string, target: GuidanceTarget | null) {
      const current = read(key);
      if (target && current.questionRevision) return false;
      const guidanceTarget = restoredGuidanceTarget(target);
      if (current.guidanceTarget?.taskId !== guidanceTarget?.taskId ||
        current.guidanceTarget?.stepId !== guidanceTarget?.stepId) {
        update(key, { guidanceTarget, revision: ++revision });
      }
      return true;
    },
    beginQuestionRevision(key: string, source: QuestionRevision, controls?: ModelControls) {
      const current = read(key);
      if (current.questionRevision || current.guidanceTarget || current.mode !== "chat" || current.webSource || current.passagePointer ||
        current.citations.length || current.messages.length || current.voice || current.voiceReviews.length ||
        current.reference || current.missingPointers.length || current.attachmentNames.length) return false;
      const preview = questionSource(source);
      if (!preview || !source.originalText.trim()) return false;
      update(key, { ...controls, parkedModelControls: controls ? { modelSelection: current.modelSelection, reasoningEffort: current.reasoningEffort } : undefined,
        questionRevision: preview, parkedQuestionDraft: current.text, text: source.originalText, revision: ++revision });
      return true;
    },
    cancelQuestionRevision(key: string) {
      const current = read(key);
      if (!current.questionRevision) return false;
      finishText(key, current);
      return true;
    },
    writeText(key: string, value: string | ((current: string) => string)) {
      const current = read(key);
      const text = typeof value === "function" ? value(current.text) : value;
      if (current.text !== text) update(key, { text, revision: ++revision });
    },
    stagePassage(key: string, passage: AttachmentPassageMessagePart, replacing?: AttachmentPassagePointer) {
      const current = read(key);
      if (!canStagePassage(current.passagePointer, passage, replacing)) return false;
      const unchanged = current.passagePointer && samePassage(current.passagePointer, passage);
      update(key, { passage, passagePointer: savedPassage(passage) }, unchanged ? "resolution" : "edit");
      return true;
    },
    removePassage(key: string, expected: SavedPassage) {
      if (read(key).passagePointer === expected) update(key, { passage: null, passagePointer: null });
    },
    addMessages(key: string, pointers: MessageReferencePointer[]) {
      const current = read(key).messages;
      const incoming = restoredMessages(pointers);
      if (pointers.length > 4 || incoming.length !== new Set(pointers.map(messagePointerKey)).size) return false;
      const added = incoming.filter(item =>
        !current.some(existing => messagePointerKey(existing.pointer) === messagePointerKey(item.pointer)));
      if (current.length + added.length > 4) return false;
      if (added.length) update(key, { messages: [...current, ...added] });
      return true;
    },
    stageVerifiedMessage(key: string, snapshot: MessageReferencePart) {
      return stageVerifiedMessages(key, [snapshot]);
    },
    stageVerifiedMessages,
    resolveMessage(key: string, expected: DraftMessageReference, snapshot: MessageReferencePart | null, failure: NonNullable<DraftMessageReference["failure"]> = "unavailable") {
      const current = read(key).messages;
      if (!current.includes(expected)) return;
      if (snapshot && (snapshot.type !== "message_reference" || messagePointerKey(snapshot) !== messagePointerKey(expected.pointer)
        || typeof snapshot.excerpt !== "string" || !snapshot.excerpt.trim()
        || Array.from(snapshot.excerpt).length !== expected.pointer.end - expected.pointer.start
        || typeof snapshot.thread_title !== "string" || !Number.isFinite(Date.parse(snapshot.created_at)))) snapshot = null;
      update(key, { messages: current.map(item => item === expected
        ? { ...item, snapshot, failure: snapshot ? null : failure } : item) }, "resolution");
    },
    replaceMessage(key: string, expected: DraftMessageReference, snapshot: MessageReferencePart,
      intent: "range" | "correction" | { lookup: MessageCorrections; hit: MessageCorrectionHit } = "range") {
      const current = read(key).messages;
      const pointer = messagePointer(snapshot);
      if (!current.includes(expected) || pointer.thread_id !== expected.pointer.thread_id ||
          pointer.role !== expected.pointer.role) return false;
      if (intent !== "range") {
        if (!expected.snapshot || pointer.role !== "assistant" ||
            !pointer.run_id?.trim() || pointer.run_id === expected.pointer.run_id ||
            snapshot.type !== "message_reference" || typeof snapshot.excerpt !== "string" ||
            typeof snapshot.thread_title !== "string" || !Number.isFinite(Date.parse(snapshot.created_at))) return false;
        if (intent === "correction") {
          if (draftThreadId(key) !== pointer.thread_id) return false;
        } else if (intent.hit.run_id !== pointer.run_id ||
          !stillCorrects(expected.snapshot, intent.lookup, intent.hit)) return false;
      } else if (pointer.run_id !== expected.pointer.run_id) return false;
      const [replacement] = restoredMessages([pointer]);
      if (!replacement || !snapshot.excerpt.trim() || Array.from(snapshot.excerpt).length !== pointer.end - pointer.start) return false;
      const nextKey = messagePointerKey(pointer);
      if (current.some(item => item !== expected && messagePointerKey(item.pointer) === nextKey)) return false;
      const messages = current.map(item => item === expected ? { ...item, pointer: replacement.pointer, snapshot, failure: null } : item);
      return update(key, { messages }, intent === "range" ? "edit" : "correction");
    },
    retryMessage(key: string, expected: DraftMessageReference) {
      update(key, { messages: read(key).messages.map(item => item === expected ? { ...item, failure: null } : item) }, "resolution");
    },
    removeMessages(key: string, expected: DraftMessageReference[]) {
      update(key, { messages: read(key).messages.filter(item => !expected.includes(item)) });
    },
    addCitation(key: string, pointer: CitationReferencePointer) {
      const { citations } = read(key);
      if (citations.some(item => sameCitation(item.pointer, pointer))) return true;
      if (citations.length >= 4) return false;
      update(key, { citations: [...citations, { pointer, snapshot: null, failed: false }] });
      return true;
    },
    addAnswerSnapshots(key: string, snapshots: readonly CitationReferenceMessagePart[]): boolean {
      if (!snapshots.length || snapshots.length > 4) return false;
      const threadId = draftThreadId(key);
      const { citations } = read(key);
      if (!threadId || citations.length + snapshots.length > 4 ||
          citations.some(item => item.failed || !item.snapshot)) return false;
      const next = citations.slice();
      for (const snapshot of snapshots) {
        if (snapshot?.type !== "citation_reference" || typeof snapshot.run_id !== "string" || !snapshot.run_id.trim() ||
            typeof snapshot.event_id !== "string" || !snapshot.event_id.trim() ||
            typeof snapshot.snippet !== "string" || typeof snapshot.locator !== "string" ||
            !Number.isFinite(Date.parse(snapshot.retrieved_at)) || !snapshot.metadata ||
            !savedAnswer(snapshot, threadId) || next.some(item =>
              sameCitation(item.pointer, snapshot) || item.snapshot?.locator === snapshot.locator)) return false;
        const { run_id, event_id } = snapshot;
        next.push({ pointer: { run_id, event_id }, snapshot, failed: false });
      }
      update(key, { citations: next });
      return true;
    },
    replaceCitation(key: string, expected: DraftCitation, snapshot: CitationReferenceMessagePart): boolean {
      const { citations } = read(key);
      const index = citations.indexOf(expected);
      if (index < 0 || citations.some(item =>
        sameCitation(item.pointer, snapshot) || item.snapshot?.locator === snapshot.locator)) return false;
      const { run_id, event_id } = snapshot;
      const next = citations.slice();
      next[index] = { pointer: { run_id, event_id }, snapshot, failed: false };
      update(key, { citations: next });
      return true;
    },
    resolveCitation(key: string, expected: DraftCitation, snapshot: CitationReferenceMessagePart | null) {
      const { citations } = read(key);
      if (!citations.includes(expected)) return;
      if (snapshot && !sameCitation(expected.pointer, snapshot)) snapshot = null;
      // The original receipt and a later reply can resolve to the same answer.
      // Keep the first selection even when the previews arrive out of order.
      let next = citations.map(item => item === expected ? { ...item, snapshot, failed: !snapshot } : item);
      if (snapshot?.metadata.kind === "human_answer") {
        const { locator } = snapshot;
        const first = next.find(item => item.snapshot?.locator === locator);
        next = next.filter(item => item === first || item.snapshot?.locator !== locator);
      }
      update(key, { citations: next }, "resolution");
    },
    retryCitation(key: string, pointer: CitationReferencePointer) {
      const { citations } = read(key);
      update(key, { citations: citations.map(item => sameCitation(item.pointer, pointer) && item.failed ? { ...item, failed: false } : item) }, "resolution");
    },
    removeCitations(key: string, expected: DraftCitation[]) {
      const current = read(key).citations;
      const citations = current.filter(item => !expected.includes(item));
      if (citations.length !== current.length) update(key, { citations });
    },
    setWebSource(key: string, source: WebSourceDraft | null) {
      if (read(key).mode === "chat") update(key, { webSource: source });
    },
    acceptWebSource(key: string, expected: WebSourceDraft) {
      if (read(key).webSource === expected) update(key, { webSource: null });
    },
    setModelControls(key: string, modelSelection: ModelSelection | null, reasoningEffort: ReasoningEffort | null) {
      const current = read(key);
      if (current.modelSelection?.provider === modelSelection?.provider && current.modelSelection?.model === modelSelection?.model
        && current.reasoningEffort === reasoningEffort) return;
      update(key, { modelSelection, reasoningEffort });
    },
    setMode(key: string, mode: ComposerDraft["mode"]) {
      if (mode === "plan" && read(key).webSource) return;
      if (read(key).mode !== mode) update(key, { mode });
    },
    setVoice(key: string, voice: File | null) {
      if (read(key).voice !== voice) {
        update(key, { voice, voiceTranscribed: false }, "memory");
      }
    },
    parkVoice(key: string, excerpt: VoiceCallReview, excludedPositions: number[]) {
      if (!excerpt.turns.length) return;
      const current = read(key);
      const review = { ...excerpt, excludedPositions, id: crypto.randomUUID() };
      update(key, { voiceReviews: [...current.voiceReviews, review] }, "memory");
    },
    correctVoiceTurn(key: string, id: string, position: number, correction: string | undefined) {
      const current = read(key);
      const reviews = current.voiceReviews;
      const review = reviews.find(item => item.id === id);
      const turn = review?.turns.find(item => item.position === position);
      if (!review || !turn || turn.correction === correction) return;
      const turns = review.turns.map(item => item === turn ? { ...item, correction } : item);
      const voiceReviews = reviews.map(item => item === review ? { ...item, turns } : item);
      update(key, { voiceReviews }, "memory");
    },
    toggleVoiceHighlight(key: string, id: string, position: number) {
      const current = read(key);
      const review = current.voiceReviews.find(item => item.id === id);
      if (!review) return;
      const updated = toggleVoiceHighlight(review, position);
      if (updated === review) return;
      const voiceReviews = current.voiceReviews.map(item => item === review ? updated : item);
      update(key, { voiceReviews }, "memory");
    },
    setVoiceSelection(key: string, id: string, excludedPositions: number[]) {
      const current = read(key);
      const index = current.voiceReviews.findIndex(review => review.id === id);
      if (index < 0) return;
      const voiceReviews = current.voiceReviews.slice();
      voiceReviews[index] = { ...voiceReviews[index]!, excludedPositions };
      update(key, { voiceReviews }, "memory");
    },
    consumeVoiceReview(key: string, id: string, append?: (current: string) => string) {
      const current = read(key);
      const voiceReviews = current.voiceReviews.filter(review => review.id !== id);
      if (voiceReviews.length === current.voiceReviews.length) return false;
      if (append) update(key, { voiceReviews, text: append(current.text), revision: ++revision });
      else update(key, { voiceReviews }, "memory");
      return true;
    },
    applyTranscript(key: string, voice: File, text: string) {
      const current = read(key);
      if (current.voice !== voice) return;
      update(key, { text, revision: ++revision, voiceTranscribed: true });
    },
    setReference(key: string, reference: ArtifactReferenceMessagePart | null) {
      const current = read(key);
      if (current.reference === reference) return;
      const pointers = [...current.missingPointers];
      const orders = [...(current.missingOrder ?? [])];
      let referenceOrder = current.reference?.artifact_id === reference?.artifact_id && current.reference?.version === reference?.version ? current.referenceOrder : undefined;
      if (reference) {
        const index = pointers.findIndex((source) => source.kind === "artifact" &&
          source.artifact_id === reference.artifact_id && source.version === reference.version &&
          source.selection !== null && source.selection?.start === reference.selection?.start &&
          source.selection?.end === reference.selection?.end);
        if (index >= 0) {
          pointers.splice(index, 1);
          [referenceOrder] = orders.splice(index, 1);
        }
      }
      update(key, { reference, referenceOrder, missingOrder: orders, ...missing(pointers) },
        pointers.length < current.missingPointers.length ? "resolution" : "edit");
    },
    setSelectedRewrite(key: string, reference: ArtifactReferenceMessagePart) {
      if (!reference.selection) return;
      const current = read(key);
      const pointers: SourcePointer[] = [];
      const orders: number[] = [];
      let referenceOrder = current.reference?.artifact_id === reference.artifact_id ? current.referenceOrder : undefined;
      current.missingPointers.forEach((source, i) => {
        const order = current.missingOrder?.[i];
        if (source.kind === "artifact" && source.artifact_id === reference.artifact_id && source.selection !== undefined) {
          referenceOrder ??= order;
        } else {
          pointers.push(source);
          if (order !== undefined) orders.push(order);
        }
      });
      update(key, { reference, referenceOrder, missingOrder: orders, ...missing(pointers) });
    },
    replaceMissingReference(key: string, pointer: SourcePointer, reference: ArtifactReferenceMessagePart): boolean {
      const current = read(key);
      if (current.reference || pointer.kind !== "artifact" || pointer.selection !== undefined || reference.selection || pointer.artifact_id !== reference.artifact_id ||
        !Number.isSafeInteger(reference.version) || reference.version <= pointer.version) return false;
      const index = current.missingPointers.findIndex((source) => source.kind === "artifact" &&
        source.selection === undefined && source.artifact_id === pointer.artifact_id && source.version === pointer.version && source.name === pointer.name);
      if (index < 0) return false;
      const pointers = [...current.missingPointers];
      const orders = [...(current.missingOrder ?? [])];
      pointers.splice(index, 1);
      const [referenceOrder] = orders.splice(index, 1);
      update(key, { reference, referenceOrder, missingOrder: orders, ...missing(pointers) });
      return true;
    },
    attachmentInsertionIndex(key: string, pointer: SourcePointer): number {
      const current = read(key);
      const files = current.activeFiles ?? [];
      if (pointer.kind !== "file") return files.length;
      const slot = current.missingPointers.findIndex((source) => source.kind === "file" && sameFile(source, pointer));
      const order = current.missingOrder?.[slot];
      if (order === undefined) return files.length;
      const index = files.findIndex((active) => active.order === undefined || active.order > order);
      return index < 0 ? files.length : index;
    },
    setAttachments,
    setAttachmentNames(key: string, names: string[]) {
      setAttachments(key, names.map((name) => ({ name })));
    },
    dismissMissing(key: string) {
      if (read(key).missingSources.length) update(key, { ...missing([]), missingOrder: [], referenceOrder: undefined });
    },
    promote(from: string, to: string) {
      if (from === to) return;
      const moved = save(to, read(from));
      const empty = { ...EMPTY_COMPOSER_DRAFT, revision: ++revision };
      // Retain the durable source if the destination could only be updated in memory.
      if (moved.memoryOnly) entries.set(from, empty);
      else save(from, empty);
      publish();
    },
    beginFollowup(key: string, expectedRevision: number) {
      const current = read(key);
      if (current.revision !== expectedRevision || current.pendingFollowup === expectedRevision) return null;
      update(key, { pendingFollowup: expectedRevision }, "memory");
      return () => {
        if (read(key).pendingFollowup === expectedRevision) {
          update(key, { pendingFollowup: undefined }, "memory");
        }
      };
    },
    acceptText(key: string, expectedRevision: number) {
      const current = read(key);
      if (current.revision !== expectedRevision) return false;
      finishText(key, current);
      return true;
    },
  };
}

export const composerDrafts = createComposerDraftStore();
