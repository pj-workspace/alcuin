import type { CitationReferenceMessagePart, CitationReferencePointer } from "@alcuin/contracts";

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

export interface ComposerDraft {
  citations: DraftCitation[];
  text: string;
  revision: number;
  memoryOnly: boolean;
}

export function composerDraftKey(workspaceId: string, agentId: string, threadId: string | null): string {
  return "alcuin:citation-draft:v1:" + JSON.stringify([workspaceId, agentId, threadId]);
}

export const EMPTY_COMPOSER_DRAFT: ComposerDraft = { citations: [], text: "", revision: 0, memoryOnly: false };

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
          draft = { ...EMPTY_COMPOSER_DRAFT, citations: restoredCitations(data.citations), revision: ++revision, text: data.text };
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
      if (!draft.text && !draft.citations.length) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ text: draft.text, citations: draft.citations.map(({ pointer: { run_id, event_id } }) => ({ run_id, event_id })) }));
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
