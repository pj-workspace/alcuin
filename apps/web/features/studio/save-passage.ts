import type { MessageReferencePointer, SavedPassage } from "@alcuin/contracts";
import { messagePointerKey } from "./composer-draft-store.ts";

export const passageLimit = 1200;

export function matchesSavedPassage(pointer: MessageReferencePointer, expected: string, saved: SavedPassage) {
  return pointer.role === "assistant" && Number.isSafeInteger(pointer.start) && pointer.start >= 0 &&
    Number.isSafeInteger(pointer.end) && pointer.end - pointer.start <= passageLimit &&
    !!expected.trim() && [...expected].length === pointer.end - pointer.start &&
    !!saved?.id && Number.isFinite(Date.parse(saved.saved_at)) &&
    saved.excerpt === expected && messagePointerKey(saved) === messagePointerKey(pointer);
}
