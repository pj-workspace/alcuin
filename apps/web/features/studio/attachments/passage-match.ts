const MAX_QUOTE_UNITS = 16_384;

export function isSearchableQuote(quote: string): boolean {
  return quote.length <= MAX_QUOTE_UNITS && [...quote.replace(/\s/gu, "")].length >= 6;
}

export function joinPdfHanLines(text: string): string {
  return text.replace(/([\p{Unified_Ideograph}〇\uF900-\uFAFF\u{2F800}-\u{2FA1F}])[ \t\u3000]*(?:\r\n?|\n)[ \t\u3000]*(?=[\p{Unified_Ideograph}〇\uF900-\uFAFF\u{2F800}-\u{2FA1F}])/gu, "$1");
}

/** A saved passage may keep a visual PDF line break which the follow-up quotes as continuous text. */
export function passageContainsQuote(match: string, quote: string, pdf: boolean): boolean {
  if (!isSearchableQuote(quote)) return false;
  function normalize(text: string) {
    if (pdf) text = joinPdfHanLines(text);
    return text.replace(/[\p{White_Space}\u001c-\u001f]+/gu, " ");
  }
  return normalize(match).includes(normalize(quote.trim()));
}
