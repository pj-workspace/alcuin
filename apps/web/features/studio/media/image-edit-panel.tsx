"use client";

import type { AttachmentResource } from "@alcuin/contracts";
import { ImageGenerationPanel } from "./image-generation-panel";
import { imageEditScope } from "./image-generation-store";

export function ImageEditPanel({ workspaceId, threadId, source, ...actions }: {
  workspaceId: string;
  threadId: string;
  source: { id: string; name: string; url: string };
  onClose: () => void;
  onAttach: (resource: AttachmentResource, blob: Blob) => boolean;
  attachDisabledReason?: string;
}) {
  const key = imageEditScope(workspaceId, threadId, source.id);
  return <ImageGenerationPanel key={key} scopeKey={key} source={source} {...actions} />;
}
