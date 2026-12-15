import type { ExecutionEvent, MessageReferenceContext } from "@alcuin/contracts";
import { useEffect, useMemo, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { loadRunCitations } from "./citations/citation-access";
import { reviewMarkers, reviewSelection } from "./citations/citation-selection";
import type { DraftMessageReference } from "./composer-draft-store";

type Reading = {
  context: MessageReferenceContext;
  events: ExecutionEvent[];
  markers: NonNullable<ReturnType<typeof reviewMarkers>>;
  sourcesFailed: boolean;
};

// Retain visited pages only within this review. Showing a different page must
// not display the previous reply or accept a late response on its behalf.
export function useMessageReview(item: DraftMessageReference, zh: boolean) {
  const [visited, setVisited] = useState(() => new Map<DraftMessageReference, Reading | "error">());
  const current = visited.get(item);
  useEffect(() => {
    if (current || !item.snapshot) return;
    const snapshot = item.snapshot;
    const request = new AbortController();
    const { signal } = request;
    function finish(value: Reading | "error") {
      if (!signal.aborted) setVisited(previous => new Map(previous).set(item, value));
    }
    async function read() {
      try {
        const context = await alcuinApi.getMessageReferenceContext(item.pointer, signal);
        if (signal.aborted) return;
        const markers = reviewMarkers(snapshot, context);
        if (!markers) return finish("error");
        const events = markers.length ? await loadRunCitations(item.pointer.run_id).catch(() => null) : [];
        finish({ context, markers, events: events ?? [], sourcesFailed: events === null });
      } catch {
        finish("error");
      }
    }
    queueMicrotask(() => { if (!signal.aborted) void read(); });
    return () => request.abort();
  }, [current, item]);
  const reading = current && current !== "error" ? current : null;
  const source = useMemo(() => reading && reviewSelection(reading.context, reading.markers, reading.events, zh), [reading, zh]);
  function retry() {
    setVisited(previous => {
      const copy = new Map(previous);
      copy.delete(item);
      return copy;
    });
  }
  return { source, context: reading?.context, failed: current === "error", sourcesFailed: reading?.sourcesFailed, retry };
}
