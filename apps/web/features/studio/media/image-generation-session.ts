"use client";

import { useSyncExternalStore } from "react";
import { AlcuinApiError } from "@alcuin/sdk";
import { alcuinApi } from "@/shared/lib/api";
import { createImageGenerationStore, emptyImageSession } from "./image-generation-store";

export const imageSessions = createImageGenerationStore({
  storage: () => typeof window === "undefined" ? null : window.sessionStorage,
  generate: async (prompt, target) => {
    const reply = target
      ? await alcuinApi.editImage(target.threadId, target.attachmentId, prompt)
      : await alcuinApi.generateImage(prompt);
    return reply.attachment;
  },
  restore: id => alcuinApi.getStagedAttachment(id, AbortSignal.timeout(12_000)),
  unavailable: error => error instanceof AlcuinApiError && [403, 404, 409, 410].includes(error.status),
});
export const promoteImageGenerationSession = imageSessions.promote;
export function useImageSession(key: string) {
  return useSyncExternalStore(imageSessions.subscribe, () => imageSessions.read(key), () => emptyImageSession);
}
export function useImageGenerationPhase(key: string) {
  return useSyncExternalStore(imageSessions.subscribe, () => imageSessions.read(key).phase, () => emptyImageSession.phase);
}
