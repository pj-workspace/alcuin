import { createDraftCipher } from "../shared/draft-crypto.ts";

export { credentialValue as sensitivePlanText } from "../shared/draft-credentials.ts";

type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type PlanDraftSnapshot = Readonly<{
  text: string | null;
  persistence: "empty" | "loading" | "saving" | "session" | "memory" | "unavailable";
}>;
const empty: PlanDraftSnapshot = Object.freeze({ text: null, persistence: "empty" });

export function planDraftKey(workspaceId: string, agentId: string, threadId: string) {
  return "alcuin:plan:v1:" + JSON.stringify([workspaceId, agentId, threadId]);
}

export function createPlanDraftStore(getStorage: () => StorageAccess | null = () =>
  typeof window === "undefined" ? null : window.sessionStorage, cipher = createDraftCipher()) {
  const entries = new Map<string, PlanDraftSnapshot>();
  const listeners = new Set<() => void>();
  const restoring = new Map<string, Promise<void>>();

  function read(key: string | null): PlanDraftSnapshot {
    return key ? entries.get(key) ?? empty : empty;
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function publish(key: string, snapshot: PlanDraftSnapshot | null) {
    if (snapshot) entries.set(key, snapshot);
    else entries.delete(key);
    if (snapshot?.persistence !== "loading") restoring.delete(key);
    listeners.forEach(notify => notify());
  }
  function remove(key: string) {
    try {
      const storage = getStorage();
      storage?.removeItem(key);
      return storage;
    } catch { return null; }
  }
  function clear(key: string) {
    // Keep a tombstone only while storage refuses deletion.
    publish(key, remove(key) ? null : empty);
  }
  function restore(key: string): Promise<void> {
    const current = entries.get(key);
    if (current === empty) {
      if (remove(key)) entries.delete(key);
      return Promise.resolve();
    }
    if (current && current.persistence !== "unavailable") {
      return restoring.get(key) ?? Promise.resolve();
    }

    let ciphertext: string | null;
    try {
      const storage = getStorage();
      if (!storage) throw new Error("Storage unavailable");
      ciphertext = storage.getItem(key);
    } catch {
      if (!current) publish(key, { text: null, persistence: "unavailable" });
      return Promise.resolve();
    }
    if (ciphertext === null) {
      if (current) publish(key, null);
      return Promise.resolve();
    }

    // A unique snapshot doubles as a revision guard across edits and clears.
    const pending: PlanDraftSnapshot = { text: null, persistence: "loading" };
    const result = cipher.decrypt(key, ciphertext).then(text => {
      if (read(key) === pending) publish(key, { text, persistence: "session" });
    }, () => {
      if (read(key) === pending) publish(key, { text: null, persistence: "unavailable" });
    });
    restoring.set(key, result);
    publish(key, pending);
    return result;
  }

  // The caller checks each field with sensitivePlanText before serialization.
  function write(key: string, text: string, memoryOnly = false) {
    const storage = remove(key);
    if (memoryOnly || !storage) {
      publish(key, { text, persistence: "memory" });
      return;
    }
    const pending: PlanDraftSnapshot = { text, persistence: "saving" };
    publish(key, pending);
    return cipher.encrypt(key, text).then(ciphertext => {
      if (read(key) !== pending) return;
      storage.setItem(key, ciphertext);
      publish(key, { text, persistence: "session" });
    }).catch(() => {
      if (read(key) === pending) publish(key, { text, persistence: "memory" });
    });
  }
  return { read, subscribe, restore, write, clear };
}

export const planDrafts = createPlanDraftStore();
