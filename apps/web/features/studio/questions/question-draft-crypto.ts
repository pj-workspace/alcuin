import { createDraftCipher } from "../shared/draft-crypto.ts";

export function createQuestionDraftCipher(keyForTab?: () => Promise<CryptoKey>) {
  return createDraftCipher(keyForTab, 22000);
}
