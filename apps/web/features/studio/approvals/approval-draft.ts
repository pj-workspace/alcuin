// Drafts stay on the open page. Never retain the action payload or a receipt.
const capacity = 32;
export const reasonLimit = 500;

export function approvalDraftKey(workspaceId: string, threadId: string | null, runId: string, approvalId: string) {
  if (!workspaceId || !threadId || !runId || !approvalId) return null;
  return JSON.stringify([workspaceId, threadId, runId, approvalId]);
}

export function createApprovalDrafts() {
  const notes = new Map<string, string>();
  const listeners = new Set<() => void>();
  function write(key: string | null, note: string) {
    if (!key || notes.get(key) === note) return;
    const removed = notes.delete(key);
    if (!removed && !note) return;
    if (note) {
      if (notes.size >= capacity) notes.delete(notes.keys().next().value!);
      notes.set(key, note.slice(0, reasonLimit));
    }
    for (const listener of listeners) listener();
  }
  return {
    read: (key: string | null) => key ? notes.get(key) ?? "" : "",
    write,
    clear: (key: string | null) => write(key, ""),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const approvalDrafts = createApprovalDrafts();
// Keep model-bound instructions separate from notes saved only in the record.
export const correctionDrafts = createApprovalDrafts();
