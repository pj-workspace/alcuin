import { isSearchableQuote } from "../attachments/passage-match.ts";
export { passageContainsQuote } from "../attachments/passage-match.ts";

// Same UTF-8 snapshot limit as the API's MAX_ARTIFACT_REFERENCE_BYTES.
const MAX_DOCUMENT_BYTES = 100_000;
type PassageFinder = (quote: string) => { start: number; end: number } | null;

export function createDocumentPassageFinder(content: string): PassageFinder {
  if (content.length > MAX_DOCUMENT_BYTES || new TextEncoder().encode(content).length > MAX_DOCUMENT_BYTES) {
    return () => null;
  }

  // Map normalized string boundaries back to the original UTF-16 boundaries.
  const offsets = [0];
  const normalized = content.replace(/\s+|\S+/gu, (run: string, start: number) => {
    if (/^\s/u.test(run)) {
      offsets.push(start + run.length);
      return " ";
    }
    for (let i = 1; i <= run.length; i++) offsets.push(start + i);
    return run;
  });

  return (quote) => {
    if (!isSearchableQuote(quote)) return null;
    const pattern = quote.trim().replace(/\s+/gu, " ");
    const start = normalized.indexOf(pattern);
    if (start < 0 || normalized.indexOf(pattern, start + 1) >= 0) return null;
    return { start: offsets[start]!, end: offsets[start + pattern.length]! };
  };
}
