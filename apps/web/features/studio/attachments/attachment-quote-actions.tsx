"use client";

import type { AttachmentPassageMessagePart } from "@alcuin/contracts";
import { useMemo, type ReactNode } from "react";
import { MarkdownQuoteAction } from "@/shared/components/markdown-content";
import type { ConversationAttachment } from "../thread-session-reducer";
import { classifyAttachment } from "./attachment-upload-model";
import { PassageReferenceButton } from "./passage-followup";
import { AttachmentQuoteAction } from "./attachment-quote-action";
import { isSearchableQuote, passageContainsQuote } from "./passage-match";

export function AttachmentQuoteActions({ passageReference, attachments, renderArtifactQuote, children }: {
  passageReference?: AttachmentPassageMessagePart;
  attachments?: ConversationAttachment[];
  renderArtifactQuote?: (quote: string) => ReactNode;
  children: ReactNode;
}) {
  const render = useMemo(() => {
    const candidates = attachments?.filter((file) => file.kind === "document" && classifyAttachment({
      name: file.name, type: file.mediaType.split(";")[0].trim(),
    }) === "document");
    if (!candidates?.length && !passageReference && !renderArtifactQuote) return undefined;
    return function renderPassageAction(quote: string) {
      if (passageReference && passageContainsQuote(passageReference.match, quote, /\.pdf$/i.test(passageReference.name))) {
        return <PassageReferenceButton allowFollowup reference={passageReference} compact />;
      }
      const artifact = renderArtifactQuote?.(quote);
      if (artifact != null) return artifact;
      return candidates?.length && isSearchableQuote(quote)
        ? <AttachmentQuoteAction quote={quote} attachments={candidates} /> : null;
    };
  }, [passageReference, attachments, renderArtifactQuote]);
  return <MarkdownQuoteAction.Provider value={render}>{children}</MarkdownQuoteAction.Provider>;
}
