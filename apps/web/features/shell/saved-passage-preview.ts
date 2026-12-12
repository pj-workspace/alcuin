import type { SavedPassage } from "@alcuin/contracts";
import { validatedMarkers } from "../studio/citations/quoted-sources.ts";

// Keep the stored range intact for navigation. Only verified prose markers
// are replaced in the list, never literal examples inside a code block.
export function passagePreview({ excerpt, citation_markers }: SavedPassage, query: string, zh: boolean) {
  const markers = citation_markers && validatedMarkers(excerpt, citation_markers);
  const chars = Array.from(excerpt);
  for (const marker of (markers || []).slice().reverse()) chars.splice(marker.start, marker.end - marker.start);
  const text = chars.join("").trim() || (zh ? "引用" : "Citation");
  const citations = markers?.length ?? 0;
  if (!query) return { text, citations };
  const position = text.search(new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"));
  if (position < 0) return { text, citations };
  const prefix = Array.from(text.slice(0, position));
  return { text: prefix.length > 24 ? "…" + prefix.slice(-22).join("") + text.slice(position) : text, citations };
}
