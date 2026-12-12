import { alcuinApi } from "@/shared/lib/api";
import { validatedMarkers } from "../citations/quoted-sources";
import { validAnswerPassage, type QuestionDraftScope } from "./question-draft";

// Read on demand for each surface. A receipt that is already in the timeline
// must not substitute for a fresh authorization check on a source preview.
export async function readAnswerQuote(
  scope: Pick<QuestionDraftScope, "threadId" | "runId" | "inputId">, controllerSignal: AbortSignal,
) {
  const signal = AbortSignal.any([controllerSignal, AbortSignal.timeout(12_000)]);
  const part = await alcuinApi.getAnswerReplyReference(scope.runId, scope.inputId, signal).catch(() => null);
  if (signal.aborted || !part || !validAnswerPassage(scope, part)) return null;
  if (part.citation_markers && !validatedMarkers(part.excerpt, part.citation_markers)) return null;
  return part;
}
