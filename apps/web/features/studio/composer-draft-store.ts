import type { MessageReferencePart, MessageReferencePointer, ArtifactReferenceMessagePart, ArtifactSelection, AttachmentPassageMessagePart, AttachmentPassagePointer, CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";

export type SavedPassage = AttachmentPassagePointer & { name: string };

let nextExcerptRowId = 0;

export interface DraftMessageReference {
  /** A draft row stays mounted while its verified source range changes. */
  rowId: number;
  pointer: MessageReferencePointer;
  snapshot: MessageReferencePart | null;
  failed: boolean;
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
      items.push({ rowId: ++nextExcerptRowId, pointer: messagePointer(p), snapshot: null, failed: false });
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

export type SavedRewrite = { kind: "artifact"; name: string; artifact_id: string; version: number; selection: ArtifactSelection };

function restoredRewrite(sources: unknown): SavedRewrite | null {
  if (!Array.isArray(sources)) return null;
  const source = sources.find(item => item?.kind === "artifact");
  if (!source || typeof source.name !== "string" || typeof source.artifact_id !== "string" ||
      !Number.isSafeInteger(source.version) || source.version < 1 || !source.selection ||
      !Number.isSafeInteger(source.selection.start) || !Number.isSafeInteger(source.selection.end)) return null;
  const { start, end } = source.selection;
  return { kind: "artifact", name: source.name, artifact_id: source.artifact_id, version: source.version, selection: { start, end } };
}

export interface ComposerDraft {
  reference: ArtifactReferenceMessagePart | null;
  rewriteSource: SavedRewrite | null;
  passagePointer: SavedPassage | null;
  passage: AttachmentPassageMessagePart | null;
  citations: DraftCitation[];
  messages: DraftMessageReference[];
  text: string;
  revision: number;
  memoryOnly: boolean;
}

export function composerDraftKey(workspaceId: string, agentId: string, threadId: string | null): string {
  return "alcuin:citation-draft:v1:" + JSON.stringify([workspaceId, agentId, threadId]);
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = { reference: null, rewriteSource: null, passagePointer: null, passage: null, citations: [], messages: [], text: "", revision: 0, memoryOnly: false };

type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function createComposerDraftStore(getStorage: () => DraftStorage | null = () =>
  typeof window === "undefined" ? null : window.sessionStorage) {
  const entries = new Map<string, ComposerDraft>();
  const listeners = new Set<() => void>();
  let revision = 0;

  function read(key: string): ComposerDraft {
    const cached = entries.get(key);
    if (cached) return cached;
    let draft: ComposerDraft = EMPTY_COMPOSER_DRAFT;
    try {
      const raw = getStorage()?.getItem(key);
      if (raw) {
        const data = JSON.parse(raw);
        if (typeof data?.text === "string") {
          draft = { ...EMPTY_COMPOSER_DRAFT, rewriteSource: restoredRewrite(data.sources), citations: restoredCitations(data.citations), messages: restoredMessages(data.messages), passagePointer: savedPassage(data.passage), revision: ++revision, text: data.text };
        }
      }
    } catch { /* Draft edits still work if the browser refuses storage. */ }
    entries.set(key, draft);
    return draft;
  }

  function save(key: string, draft: ComposerDraft) {
    let memoryOnly = false;
    try {
      const storage = getStorage();
      if (!storage) throw new Error("Storage unavailable");
      if (!draft.text && !draft.rewriteSource && !draft.passagePointer && !draft.citations.length && !draft.messages.length) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ text: draft.text, messages: draft.messages.map(item => item.pointer), sources: draft.rewriteSource ? [draft.rewriteSource] : undefined, passage: draft.passagePointer ?? undefined, citations: draft.citations.map(({ pointer: { run_id, event_id } }) => ({ run_id, event_id })) }));
    } catch { memoryOnly = true; }
    entries.set(key, draft.memoryOnly === memoryOnly ? draft : { ...draft, memoryOnly });
  }

  function publish() { listeners.forEach((listener) => listener()); }
  function update(key: string, patch: Partial<ComposerDraft>) {
    save(key, { ...read(key), ...patch });
    publish();
  }

  return {
    read,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    promote(from: string, to: string) {
      if (from === to) return;
      save(to, read(from));
      save(from, { ...EMPTY_COMPOSER_DRAFT, revision: ++revision });
      publish();
    },
    writeText(key: string, value: string | ((current: string) => string)) {
      const current = read(key);
      const text = typeof value === "function" ? value(current.text) : value;
      if (current.text !== text) update(key, { text, revision: ++revision });
    },
    setDocument(key: string, reference: ArtifactReferenceMessagePart | null) {
      const selection = reference?.selection;
      const rewriteSource: SavedRewrite | null = reference && selection ? {
        kind: "artifact", name: reference.title, artifact_id: reference.artifact_id, version: reference.version,
        selection: { start: selection.start, end: selection.end },
      } : null;
      update(key, { reference, rewriteSource });
    },
    stagePassage(key: string, passage: AttachmentPassageMessagePart, replacing?: AttachmentPassagePointer) {
      const current = read(key);
      if (!canStagePassage(current.passagePointer, passage, replacing)) return false;
      update(key, { passage, passagePointer: savedPassage(passage) });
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
    resolveMessage(key: string, expected: DraftMessageReference, snapshot: MessageReferencePart | null) {
      const current = read(key).messages;
      if (!current.includes(expected)) return;
      if (snapshot && messagePointerKey(snapshot) !== messagePointerKey(expected.pointer)) snapshot = null;
      update(key, { messages: current.map(item => item === expected ? { ...item, snapshot, failed: !snapshot } : item) });
    },
    replaceMessage(key: string, expected: DraftMessageReference, snapshot: MessageReferencePart) {
      const current = read(key).messages;
      const pointer = messagePointer(snapshot);
      if (!current.includes(expected) || pointer.thread_id !== expected.pointer.thread_id ||
          pointer.run_id !== expected.pointer.run_id || pointer.role !== expected.pointer.role) return false;
      const [replacement] = restoredMessages([pointer]);
      if (!replacement || !snapshot.excerpt.trim() || Array.from(snapshot.excerpt).length !== pointer.end - pointer.start) return false;
      const nextKey = messagePointerKey(pointer);
      if (current.some(item => item !== expected && messagePointerKey(item.pointer) === nextKey)) return false;
      update(key, { messages: current.map(item => item === expected ? { ...item, pointer: replacement.pointer, snapshot, failed: false } : item) });
      return true;
    },
    retryMessage(key: string, expected: DraftMessageReference) {
      update(key, { messages: read(key).messages.map(item => item === expected ? { ...item, failed: false } : item) });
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
    resolveCitation(key: string, expected: DraftCitation, snapshot: CitationReferenceMessagePart | null) {
      const { citations } = read(key);
      if (!citations.includes(expected)) return;
      if (snapshot && !sameCitation(expected.pointer, snapshot)) snapshot = null;
      update(key, { citations: citations.map(item => item === expected ? { ...item, snapshot, failed: !snapshot } : item) });
    },
    retryCitation(key: string, pointer: CitationReferencePointer) {
      const { citations } = read(key);
      update(key, { citations: citations.map(item => sameCitation(item.pointer, pointer) && item.failed ? { ...item, failed: false } : item) });
    },
    removeCitations(key: string, expected: DraftCitation[]) {
      const current = read(key).citations;
      const citations = current.filter(item => !expected.includes(item));
      if (citations.length !== current.length) update(key, { citations });
    },
  };
}

export const composerDrafts = createComposerDraftStore();
