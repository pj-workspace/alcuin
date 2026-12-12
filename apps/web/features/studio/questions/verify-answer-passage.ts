import type { MessageReferencePart, MessageReferencePointer } from "@alcuin/contracts";
import { alcuinApi } from "@/shared/lib/api";
import { reviewMarkers, reviewSelection } from "../citations/citation-selection";
import { verifiedQuoteMarkers } from "../citations/quoted-sources";

// Verify against the saved public message before changing either kind of
// answer draft. The server checks the selection again when it claims the answer.
export async function verifyAnswerPassage(pointer: MessageReferencePointer, expected: string,
  signal: AbortSignal, zh: boolean): Promise<MessageReferencePart> {
  const request = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
  const context = await alcuinApi.getMessageReferenceContext(pointer, request).catch(() => null);
  if (!context?.reference || request.aborted) {
    throw new Error(zh ? "暂时无法读取原文，请重试。" : "Couldn’t load the passage. Try again.");
  }
  const markers = verifiedQuoteMarkers(pointer, expected, context);
  const windowMarkers = reviewMarkers(context.reference, context);
  const selection = windowMarkers && reviewSelection(context, windowMarkers, [], zh);
  if (!markers || !selection || selection.splitMarker || selection.splitNewline) {
    throw new Error(zh ? "无法核对这段原文，请重新选取。" : "Couldn’t verify this passage. Select it again.");
  }
  return { ...context.reference, citation_markers: markers };
}
