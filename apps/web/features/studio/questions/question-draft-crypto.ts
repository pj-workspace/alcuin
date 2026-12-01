// A tab carries only a random key identifier. IndexedDB structured-clones the
// non-extractable key, which is never serialized to text or exported.
const tabKey = "alcuin:question:tab:v1";
const lifetime = 24 * 60 * 60 * 1000;
type KeyRecord = { key: CryptoKey; expires: number };

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let blocked = false;
    const request = indexedDB.open("alcuin-question-drafts", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys").createIndex("expires", "expires");
    };
    request.onerror = () => reject(new Error("Question key storage unavailable"));
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Question key storage blocked"));
    };
  });
}

async function getKey(): Promise<CryptoKey> {
  let id = sessionStorage.getItem(tabKey);
  if (!id || !/^[0-9a-f-]{36}$/.test(id)) {
    id = crypto.randomUUID();
    sessionStorage.setItem(tabKey, id);
  }
  const identifier = id;
  const candidate = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const db = await openDatabase();
  try {
    return await new Promise<CryptoKey>((resolve, reject) => {
      const now = Date.now();
      const tx = db.transaction("keys", "readwrite");
      const store = tx.objectStore("keys");
      const expired = store.index("expires").openCursor(IDBKeyRange.upperBound(now));
      expired.onsuccess = () => {
        const cursor = expired.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      let key = candidate;
      const lookup = store.get(identifier);
      lookup.onsuccess = () => {
        const existing = lookup.result as KeyRecord | undefined;
        if (existing && existing.expires > now) key = existing.key;
        store.put({ key, expires: now + lifetime }, identifier);
      };
      tx.oncomplete = () => resolve(key);
      tx.onabort = () => reject(new Error("Question key storage unavailable"));
    });
  } finally { db.close(); }
}

let cached: { key: Promise<CryptoKey>; expires: number } | undefined;
function browserKey() {
  if (!cached || cached.expires <= Date.now()) {
    cached = { key: getKey().catch(error => { cached = undefined; throw error; }), expires: Date.now() + lifetime };
  }
  return cached.key;
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}

function decode(value: string) {
  return Uint8Array.from(atob(value), char => char.charCodeAt(0));
}

export function createQuestionDraftCipher(keyForTab: () => Promise<CryptoKey> = browserKey) {
  const encoder = new TextEncoder();
  return {
    async encrypt(scopeKey: string, answer: string) {
      const key = await keyForTab();
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(scopeKey) },
        key, encoder.encode(answer));
      return "e1." + encode(iv) + "." + encode(new Uint8Array(data));
    },
    async decrypt(scopeKey: string, value: string) {
      if (value.length > 22000 || !/^e1\.[A-Za-z0-9+/]{16}\.[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error("Invalid question draft");
      const [, iv, ciphertext] = value.split(".");
      const data = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(iv), additionalData: encoder.encode(scopeKey) },
        await keyForTab(), decode(ciphertext));
      return new TextDecoder("utf-8", { fatal: true }).decode(data);
    },
  };
}
