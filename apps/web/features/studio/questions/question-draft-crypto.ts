import { createDraftCipher } from "../shared/draft-crypto.ts";

// A quoted draft includes JSON-escaped answer text, excerpt and citation markers.
export const maxQuestionCiphertext = 65536;

export function createQuestionDraftCipher(keyForTab?: () => Promise<CryptoKey>) {
  return createDraftCipher(keyForTab, maxQuestionCiphertext);
}
