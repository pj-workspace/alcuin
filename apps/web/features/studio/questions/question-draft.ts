import type { MessageReferencePart } from "@alcuin/contracts";
import { credentialValue } from "../shared/draft-credentials.ts";
import { createQuestionDraftCipher, maxQuestionCiphertext } from "./question-draft-crypto.ts";
import type { QuestionRecord } from "./question-model";

export type QuestionDraftScope = { workspaceId: string; threadId: string; runId: string; inputId: string };
type Prompt = Pick<QuestionRecord, "id" | "question" | "options" | "taskId"> & Partial<Pick<QuestionRecord, "state">>;
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Content = { answer: string; fromOption?: boolean; passage?: MessageReferencePart | null };
type Draft = Readonly<Content & {
  revision: number;
  restoring?: boolean;
  persistence: "empty" | "pending" | "session" | "memory" | "unavailable";
}>;
export const EMPTY_QUESTION_DRAFT: Draft = Object.freeze({ answer: "", revision: 0, persistence: "empty" });

export function validQuestionDraftScope(scope: QuestionDraftScope) {
  const parts = [scope.workspaceId, scope.threadId, scope.runId, scope.inputId];
  return parts.every(part => typeof part === "string" && part.length <= 512 && part.trim());
}

function storageKey(scope: QuestionDraftScope) {
  return validQuestionDraftScope(scope)
    ? "alcuin:question:v1:" + JSON.stringify([scope.workspaceId, scope.threadId, scope.runId, scope.inputId]) : null;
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

export function validAnswerPassage(scope: Pick<QuestionDraftScope, "threadId" | "runId">, part: MessageReferencePart) {
  return part.type === "message_reference" && part.role === "assistant" && part.thread_id === scope.threadId
    && typeof part.run_id === "string" && !!part.run_id.trim() && part.run_id !== scope.runId
    && typeof part.thread_title === "string" && typeof part.created_at === "string"
    && Number.isSafeInteger(part.start) && Number.isSafeInteger(part.end) && part.start >= 0
    && part.end > part.start && part.end - part.start <= 1200
    && typeof part.excerpt === "string" && !!part.excerpt.trim() && [...part.excerpt].length === part.end - part.start
    && (part.citation_markers === undefined || (Array.isArray(part.citation_markers)
      && part.citation_markers.every(m => m && typeof m.citation_id === "string"
        && Number.isSafeInteger(m.start) && Number.isSafeInteger(m.end) && m.start >= 0 && m.end > m.start)));
}

function sensitiveContent({ answer, passage: part }: Content) {
  return credentialValue(answer) || (part && ([part.excerpt, part.thread_title, part.run_id, part.created_at].some(credentialValue)
    || part.citation_markers?.some(m => credentialValue(m.citation_id))));
}

// Keep arbitrary legacy answer strings (including JSON) distinct from quoted drafts.
const quotedPrefix = "q2.";
const maxAnswerCiphertext = 22000;
const optionIndex = /^[0-4]$/;

// Presence only. The prompt and authenticated contents are checked later by read().
function storedDraftPresent(value: string) {
  if (optionIndex.test(value)) return true;
  const quoted = value.startsWith(quotedPrefix);
  const encrypted = quoted ? value.slice(quotedPrefix.length) : value;
  if (encrypted.length > (quoted ? maxQuestionCiphertext : maxAnswerCiphertext)) return false;
  const payload = /^e1\.[A-Za-z0-9+/]{16}\.([A-Za-z0-9+/]+={0,2})$/.exec(encrypted)?.[1];
  // Base64 of at least one byte of content and a 16-byte AES-GCM tag.
  return !!payload && payload.length % 4 === 0 && payload.replace(/=+$/, "").length >= 23;
}

function promptIdentity(record: Prompt) {
  return JSON.stringify([record.taskId, record.question, record.options]);
}

export function createQuestionDraftStore(getStorage: () => StorageAccess | null = () =>
  typeof window === "undefined" ? null : window.sessionStorage, cipher = createQuestionDraftCipher()) {
  const entries = new Map<string, Draft>();
  const prompts = new Map<string, string>();
  const restoringQuotes = new WeakSet<Draft>();
  const listeners = new Map<string, Set<() => void>>();
  let revision = 0;
  function remove(key: string) {
    try { getStorage()?.removeItem(key); return true; } catch { return false; }
  }
  function publish(key: string, draft: Draft) {
    entries.set(key, draft);
    listeners.get(key)?.forEach(notify => notify());
  }
  function hasDraft(scope: QuestionDraftScope): boolean {
    const key = storageKey(scope);
    if (!key) return false;
    const cached = entries.get(key);
    if (cached) return !!(cached.restoring || cached.passage || cached.answer.trim());
    try {
      const value = getStorage()?.getItem(key);
      return value != null && storedDraftPresent(value);
    } catch { return false; }
  }
  function read(scope: QuestionDraftScope, record: Prompt): Draft {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id) return EMPTY_QUESTION_DRAFT;
    const cached = entries.get(key);
    const identity = promptIdentity(record);
    if (cached && prompts.get(key) !== identity) {
      entries.delete(key);
      prompts.delete(key);
      remove(key);
    } else if (cached) return cached;
    try {
      const index = getStorage()?.getItem(key);
      if (index == null) return EMPTY_QUESTION_DRAFT;
      prompts.set(key, identity);
      if (optionIndex.test(index) && recoverableOption(record, Number(index))) {
        const draft: Draft = { answer: record.options[Number(index)], fromOption: true, revision: ++revision, persistence: "session" };
        entries.set(key, draft);
        return draft;
      }
      const quoted = index.startsWith(quotedPrefix);
      const ciphertext = quoted ? index.slice(quotedPrefix.length) : index;
      if (ciphertext.length <= (quoted ? maxQuestionCiphertext : maxAnswerCiphertext)
        && ciphertext.startsWith("e1.") && !sensitivePrompt(record.question)) {
        const pending: Draft = { answer: "", revision: ++revision, persistence: "pending", restoring: true };
        if (quoted) restoringQuotes.add(pending);
        entries.set(key, pending);
        void cipher.decrypt(quoted ? key + quotedPrefix + identity : key, ciphertext).then(value => {
          if (entries.get(key) !== pending) return;
          // Keep the existing q2 wire format so encrypted task drafts survive an upgrade.
          const decoded = quoted ? JSON.parse(value) : { answer: value };
          const content: Content = { answer: decoded.answer, fromOption: decoded.fromOption, passage: decoded.stepReference };
          if (typeof content.answer !== "string" || content.answer.length > 4000
            || (quoted ? !content.passage || !validAnswerPassage(scope, content.passage) : !content.answer)) {
            throw new Error("Invalid draft");
          }
          if (sensitiveContent(content)) {
            clear(scope, pending.revision);
            return;
          }
          publish(key, { answer: content.answer, fromOption: content.fromOption === true, passage: content.passage,
            revision: pending.revision, persistence: "session" });
        }).catch(() => {
          if (entries.get(key) !== pending) return;
          publish(key, { ...pending, restoring: false, persistence: "unavailable" });
        });
        return pending;
      }
      remove(key);
      prompts.delete(key);
    } catch {
      const inaccessible: Draft = { answer: "", revision: ++revision, persistence: "unavailable" };
      prompts.set(key, identity);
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
    if (remove(key)) { entries.delete(key); prompts.delete(key); }
    else entries.set(key, EMPTY_QUESTION_DRAFT);
    listeners.get(key)?.forEach(notify => notify());
  }
  function write(scope: QuestionDraftScope, record: Prompt, answer: string, source: "typed" | "option" = "typed") {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id || (record.state && record.state !== "pending")) return;
    const current = read(scope, record);
    // Legacy answers can still be explicitly replaced during restoration. A quoted
    // draft must first recover its attachment so typing cannot silently drop it.
    if (restoringQuotes.has(current) || (answer.length > 4000 && current.passage)) return;
    save(scope, record, key, { answer, passage: current.passage, fromOption: source === "option" });
  }
  function setPassage(scope: QuestionDraftScope, record: Prompt, passage: MessageReferencePart | null) {
    const key = storageKey(scope);
    if (!key || scope.inputId !== record.id || (record.state && record.state !== "pending")
      || (passage && !validAnswerPassage(scope, passage))) return false;
    // A delayed picker callback must never invalidate a newer prompt.
    if (entries.has(key) && prompts.has(key) && prompts.get(key) !== promptIdentity(record)) return false;
    const current = read(scope, record);
    if (current.restoring || current.persistence === "unavailable") return false;
    if (!passage && !current.passage) return true;
    save(scope, record, key, { answer: current.answer, fromOption: current.fromOption, passage });
    return true;
  }
  function save(scope: QuestionDraftScope, record: Prompt, key: string, content: Content) {
    const { answer, passage } = content;
    if ((!answer && !passage) || answer.length > 4000) { clear(scope); return; }
    prompts.set(key, promptIdentity(record));
    const next = ++revision;
    const index = content.fromOption && !passage ? record.options.indexOf(answer) : -1;
    if (sensitivePrompt(record.question) || sensitiveContent(content)) {
      remove(key);
      publish(key, { ...content, revision: next, persistence: "memory" });
      return;
    }
    try {
      const storage = getStorage();
      if (!storage) throw new Error("Storage unavailable");
      if (recoverableOption(record, index)) {
        storage.setItem(key, String(index));
        publish(key, { ...content, revision: next, persistence: "session" });
        return;
      }
      const pending: Draft = { ...content, revision: next, persistence: "pending" };
      publish(key, pending);
      const aad = passage ? key + quotedPrefix + promptIdentity(record) : key;
      void cipher.encrypt(aad, passage ? JSON.stringify({ answer, fromOption: content.fromOption, stepReference: passage }) : answer).then(encrypted => {
        if (entries.get(key) !== pending) return;
        if (encrypted.length > maxQuestionCiphertext) throw new Error("Draft too large");
        storage.setItem(key, passage ? quotedPrefix + encrypted : encrypted);
        publish(key, { ...pending, persistence: "session" });
      }).catch(() => {
        if (entries.get(key) === pending) publish(key, { ...pending, persistence: "memory" });
      });
    } catch {
      publish(key, { ...content, revision: next, persistence: "memory" });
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
  return { hasDraft, read, write, setPassage, clear, retry, subscribe };
}

export const questionDraftStore = createQuestionDraftStore();
