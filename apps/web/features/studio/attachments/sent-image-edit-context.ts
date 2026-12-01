"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import { createContext } from "react";

export const SentImageEditContext = createContext<{
  workspaceId: string;
  threadId: string;
  attachDisabledReason?: string;
  onAttach: (resource: AttachmentResource, blob: Blob) => boolean;
} | null>(null);
