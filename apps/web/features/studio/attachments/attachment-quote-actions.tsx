"use client";

import type { AttachmentPassageMessagePart } from "@alcuin/contracts";
import { useMemo, type ReactNode } from "react";
import { MarkdownQuoteAction } from "@/shared/components/markdown-content";
import type { ConversationAttachment } from "../thread-session-reducer";
import { classifyAttachment } from "./attachment-upload-model";
import { PassageReferenceButton } from "./passage-followup";
import { AttachmentQuoteAction } from "./attachment-quote-action";
import { isSearchableQuote, passageContainsQuote } from "./passage-match";

export function AttachmentQuoteActions({ passageReference, attachments, children }: {
  passageReference?: AttachmentPassageMessagePart;
  attachments?: ConversationAttachment[];
  children: ReactNode;
}) {
  const render = useMemo(() => {
    const candidates = attachments?.filter((file) => file.kind === "document" && classifyAttachment({
      name: file.name, type: file.mediaType.split(";")[0].trim(),
    }) === "document");
    if (!candidates?.length && !passageReference) return undefined;
    return function renderPassageAction(quote: string) {
      if (passageReference && passageContainsQuote(passageReference.match, quote, /\.pdf$/i.test(passageReference.name))) {
        return <PassageReferenceButton allowFollowup reference={passageReference} compact />;
      }
      return candidates?.length && isSearchableQuote(quote)
        ? <AttachmentQuoteAction quote={quote} attachments={candidates} /> : null;
    };
  }, [passageReference, attachments]);
  return <MarkdownQuoteAction.Provider value={render}>{children}</MarkdownQuoteAction.Provider>;
}
