import { createQuestionDraftCipher } from "./question-draft-crypto.ts";
import type { QuestionRecord } from "./question-model";

export type QuestionDraftScope = { workspaceId: string; threadId: string; runId: string; inputId: string };
type Prompt = Pick<QuestionRecord, "id" | "question" | "options">;
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Draft = Readonly<{ answer: string; revision: number; persistence: "empty" | "pending" | "session" | "memory" | "unavailable" }>;
export const EMPTY_QUESTION_DRAFT: Draft = Object.freeze({ answer: "", revision: 0, persistence: "empty" });

export function validQuestionDraftScope(scope: QuestionDraftScope) {
  const parts = [scope.workspaceId, scope.threadId, scope.runId, scope.inputId];
  return parts.every(part => typeof part === "string" && part.length <= 512 && part.trim());
}

function storageKey(scope: QuestionDraftScope) {
  return validQuestionDraftScope(scope)
    ? "alcuin:question:v1:" + JSON.stringify([scope.workspaceId, scope.threadId, scope.runId, scope.inputId]) : null;
}

// Mirrors server credential patterns. Configured server secrets are unavailable in the browser.
function credentialValue(value: string) {
  return /-----BEGIN|ssh-(?:rsa|ed25519)|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bAIza[\w-]{30,}/.test(value)
    || /\b(?:ghp|github_pat|xox[baprs]|pk|sk)[_-][\w-]+|\w+:\/\/[^\s/]+:[^\s/]+@|\beyJ[\w-]+\.eyJ[\w-]+\./i.test(value)
    || /\bbearer\s+\S|\b(?:password|passwd|passphrase|credential|secret|api[ _-]?key|private[ _-]?key|token|authorization|otp|pin)\b["']?\s*(?:[:=]|\bis\b)/i.test(value)
    || /(?:密码|口令|凭据|密钥|令牌|验证码|憑證|密碼|金鑰)\s*(?:[:：=]|是|为)/.test(value)
    || /^[^\s]*[-_](?:password|passwd|passphrase|secret)$/i.test(value);
}
function sensitivePrompt(value: string) {
  return credentialValue(value)
    || /password|passwd|passphrase|credential|secret|api[ _-]?key|private[ _-]?key|token|authorization/i.test(value)
    || /密码|口令|凭据|密钥|令牌|验证码|憑證|密碼|金鑰|\b(?:pin|otp)\b|one.time.code|verification.code/i.test(value);
}
function recoverableOption(record: Prompt, index: number) {
  const option = record.options[index];
  return index >= 0 && index < 5 && typeof option === "string" && option.length > 0 && option.length <= 160
    && !credentialValue(option) && !sensitivePrompt(record.question);
}

export function createQuestionDraftStore(getStorage: () => StorageAccess | null = () =>
  typeof window === "undefined" ? null : window.sessionStorage, cipher = createQuestionDraftCipher()) {
  const entries = new Map<string, Draft>();
  const listeners = new Map<string, Set<() => void>>();
  let revision = 0;
  function remove(key: string) {
    try { getStorage()?.removeItem(key); return true; } catch { return false; }
  }
  function publish(key: string, draft: Draft) {
    entries.set(key, draft);
    listeners.get(key)?.forEach(notify => notify());
  }
  function read(scope: QuestionDraftScope, record: Prompt): Draft {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id) return EMPTY_QUESTION_DRAFT;
    const cached = entries.get(key);
    if (cached) return cached;
    try {
      const index = getStorage()?.getItem(key);
      if (index == null) return EMPTY_QUESTION_DRAFT;
      if (/^[0-4]$/.test(index) && recoverableOption(record, Number(index))) {
        const draft: Draft = { answer: record.options[Number(index)], revision: ++revision, persistence: "session" };
        entries.set(key, draft);
        return draft;
      }
      if (index.length <= 22000 && index.startsWith("e1.") && !sensitivePrompt(record.question)) {
        const pending: Draft = { answer: "", revision: ++revision, persistence: "pending" };
        entries.set(key, pending);
        void cipher.decrypt(key, index).then(answer => {
          if (entries.get(key) !== pending) return;
          if (credentialValue(answer)) {
            clear(scope, pending.revision);
            return;
          }
          if (!answer || answer.length > 4000) throw new Error("Invalid draft");
          publish(key, { answer, revision: pending.revision, persistence: "session" });
        }).catch(() => {
          if (entries.get(key) !== pending) return;
          publish(key, { ...pending, persistence: "unavailable" });
        });
        return pending;
      }
      remove(key);
    } catch {
      const inaccessible: Draft = { answer: "", revision: ++revision, persistence: "unavailable" };
      entries.set(key, inaccessible);
      return inaccessible;
    }
    return EMPTY_QUESTION_DRAFT;
  }
  function retry(scope: QuestionDraftScope, record: Prompt) {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id || entries.get(key)?.persistence !== "unavailable") return;
    entries.delete(key);
    read(scope, record);
    listeners.get(key)?.forEach(notify => notify());
  }
  function clear(scope: QuestionDraftScope, expectedRevision?: number) {
    const key = storageKey(scope);
    if (!key || (expectedRevision !== undefined && expectedRevision !== (entries.get(key)?.revision ?? 0))) return;
    if (remove(key)) entries.delete(key);
    else entries.set(key, EMPTY_QUESTION_DRAFT);
    listeners.get(key)?.forEach(notify => notify());
  }
  function write(scope: QuestionDraftScope, record: Prompt, answer: string, source: "typed" | "option" = "typed") {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id) return;
    if (!answer || answer.length > 4000) { clear(scope); return; }
    const next = ++revision;
    const index = source === "option" ? record.options.indexOf(answer) : -1;
    if (sensitivePrompt(record.question) || credentialValue(answer)) {
      remove(key);
      publish(key, { answer, revision: next, persistence: "memory" });
      return;
    }
    try {
      const storage = getStorage();
      if (!storage) throw new Error("Storage unavailable");
      if (recoverableOption(record, index)) {
        storage.setItem(key, String(index));
        publish(key, { answer, revision: next, persistence: "session" });
        return;
      }
      const pending: Draft = { answer, revision: next, persistence: "pending" };
      publish(key, pending);
      void cipher.encrypt(key, answer).then(encrypted => {
        if (entries.get(key) !== pending) return;
        storage.setItem(key, encrypted);
        publish(key, { ...pending, persistence: "session" });
      }).catch(() => {
        if (entries.get(key) === pending) publish(key, { ...pending, persistence: "memory" });
      });
    } catch {
      publish(key, { answer, revision: next, persistence: "memory" });
    }
  }
  function subscribe(scope: QuestionDraftScope, notify: () => void) {
    const key = storageKey(scope);
    if (!key) return () => {};
    const group = listeners.get(key) ?? new Set();
    group.add(notify);
    listeners.set(key, group);
    return () => {
      group.delete(notify);
      if (!group.size) listeners.delete(key);
    };
  }
  return { read, write, clear, retry, subscribe };
}

export const questionDraftStore = createQuestionDraftStore();
