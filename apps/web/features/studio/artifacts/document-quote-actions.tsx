"use client";

import type { ArtifactReferenceMessagePart, AttachmentPassageMessagePart } from "@alcuin/contracts";
import { BookOpen } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useI18n } from "@/shared/lib/i18n";
import { ArtifactReferenceDialog } from "./artifact-reference";
import type { ConversationAttachment } from "../thread-session-reducer";
import { AttachmentQuoteActions } from "../attachments/attachment-quote-actions";
import { createDocumentPassageFinder } from "./document-passage";

export function DocumentQuoteActions({ reference, passageReference, attachments, children }: {
  reference?: ArtifactReferenceMessagePart;
  passageReference?: AttachmentPassageMessagePart;
  attachments?: ConversationAttachment[];
  children: ReactNode;
}) {
  const renderArtifactQuote = useMemo(() => {
    if (!reference?.sha256) return undefined;
    let find: ReturnType<typeof createDocumentPassageFinder> | undefined;
    return function renderArtifactPassage(quote: string) {
      find ??= createDocumentPassageFinder(reference.content);
      const passage = find(quote);
      return passage ? <PassageButton reference={reference} passage={passage} /> : null;
    };
  }, [reference]);
  return <AttachmentQuoteActions passageReference={passageReference} attachments={attachments} renderArtifactQuote={renderArtifactQuote}>
    {children}
  </AttachmentQuoteActions>;
}

function PassageButton({ reference, passage }: {
  reference: ArtifactReferenceMessagePart;
  passage: { start: number; end: number };
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="document-passage-action" aria-haspopup="dialog"
      onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); setOpen(true); }}>
      <BookOpen size={14} aria-hidden="true" />{t("Show in document")}
    </button>
    {open && <ArtifactReferenceDialog sent reference={reference} passage={passage} onClose={() => setOpen(false)} />}
  </>;
}
