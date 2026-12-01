import type { AttachmentResource } from "@alcuin/contracts";

export type GenerationPhase = "editing" | "generating" | "ready" | "failed" | "restoring";
export interface ImageSession {
  phase: GenerationPhase;
  prompt: string;
  image: AttachmentResource | null;
  savedId: string | null;
  error?: "generation" | "recovery" | "unavailable";
}
export const emptyImageSession: ImageSession = { phase: "editing", prompt: "", image: null, savedId: null };
// Independent of the versioned composer storage format.
export function imageGenerationScope(workspaceId: string, agentId: string, threadId: string | null) {
  return JSON.stringify([workspaceId, agentId, threadId]);
}

export function imageEditScope(workspaceId: string, threadId: string, attachmentId: string) {
  return JSON.stringify([workspaceId, threadId, attachmentId, "image-edit"]);
}

type EditTarget = { threadId: string; attachmentId: string };
function editTarget(scope: string): EditTarget | undefined {
  const [, threadId, attachmentId, mode] = JSON.parse(scope);
  if (mode === "image-edit") return { threadId, attachmentId };
}

function validImage(image: AttachmentResource, scope: string) {
  const target = editTarget(scope);
  const source = image.generation?.source;
  const matchesSource = target
    ? source?.thread_id === target.threadId && source?.attachment_id === target.attachmentId && image.id !== target.attachmentId
    : !source;
  return matchesSource && image.id && image.kind === "image" && image.status === "ready" && image.generation &&
    image.workspace_id === JSON.parse(scope)[0];
}

type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Entry = { key: string; value: ImageSession; busy: boolean };

// Retain the description in memory while editing. Only a completed attachment's
// identity is persisted so reopening never makes a paid generation request.
export function createImageGenerationStore(deps: {
  storage: () => StorageAccess | null;
  generate: (prompt: string, target?: EditTarget) => Promise<AttachmentResource>;
  restore: (id: string) => Promise<AttachmentResource>;
  unavailable: (error: unknown) => boolean;
}) {
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const storageKey = (scope: string) => "alcuin:generated-image:" + scope;
  function persist(scope: string, id: string | null) {
    try {
      if (id) deps.storage()?.setItem(storageKey(scope), id);
      else deps.storage()?.removeItem(storageKey(scope));
    } catch { /* Private browsing can still keep the result in this tab's memory. */ }
  }
  function entry(scope: string) {
    const cached = entries.get(scope);
    if (cached) return cached;
    let id: string | null = null;
    try { id = deps.storage()?.getItem(storageKey(scope)) ?? null; } catch { /* Storage is optional. */ }
    const value: ImageSession = id ? { ...emptyImageSession, phase: "restoring", savedId: id } : emptyImageSession;
    const item = { key: scope, value, busy: false };
    entries.set(scope, item);
    return item;
  }
  function notify() { for (const listener of listeners) listener(); }
  function update(item: Entry, patch: Partial<ImageSession>) {
    item.value = { ...item.value, ...patch };
    notify();
  }
  async function restore(scope: string) {
    const item = entry(scope);
    const id = item.value.savedId;
    if (!id || item.busy || item.value.image) return;
    item.busy = true;
    update(item, { phase: "restoring", error: undefined });
    try {
      const image = await deps.restore(id);
      if (!image.generation || image.id !== id || !validImage(image, item.key)) {
        persist(item.key, null);
        update(item, { phase: "failed", savedId: null, error: "unavailable" });
        return;
      }
      update(item, { phase: "ready", image, prompt: image.generation.prompt });
    } catch (error) {
      const unavailable = deps.unavailable(error);
      if (unavailable) persist(item.key, null);
      update(item, { phase: "failed", error: unavailable ? "unavailable" : "recovery", savedId: unavailable ? null : id });
    } finally { item.busy = false; }
  }
  return {
    read: (key: string) => entry(key).value,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    edit(key: string, prompt: string) {
      const item = entry(key);
      if (!item.busy) update(item, { phase: "editing", prompt, error: undefined });
    },
    async generate(key: string) {
      const item = entry(key);
      const prompt = item.value.prompt.trim();
      if (!prompt || item.busy || item.value.phase === "ready" || item.value.phase === "restoring" || item.value.error === "recovery") return;
      item.busy = true;
      update(item, { phase: "generating", error: undefined });
      try {
        const image = await deps.generate(prompt, editTarget(item.key));
        if (!image.generation || !validImage(image, item.key)) throw new Error("Missing image provenance");
        persist(item.key, image.id);
        update(item, { phase: "ready", image, prompt: image.generation.prompt, savedId: image.id });
      } catch {
        update(item, { phase: "failed", error: "generation" });
      } finally { item.busy = false; }
    },
    restore,
    showResult(key: string) {
      const item = entry(key);
      if (!item.busy && item.value.image) update(item, { phase: "ready", error: undefined });
    },
    consume(key: string, id: string) {
      const item = entry(key);
      if (item.value.image?.id !== id || item.busy) return;
      persist(key, null);
      entries.delete(key);
      notify();
    },
    promote(from: string, to: string) {
      if (from === to) return;
      const item = entry(from);
      if (item.value === emptyImageSession || entry(to).value !== emptyImageSession) return;
      entries.delete(from);
      item.key = to;
      entries.set(to, item);
      if (item.value.savedId) { persist(to, item.value.savedId); persist(from, null); }
      notify();
    },
  };
}
