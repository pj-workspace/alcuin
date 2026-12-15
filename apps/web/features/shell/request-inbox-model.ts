import type { PendingRequestIndex, PendingRequestItem } from "@alcuin/contracts";

export type RequestFilter = "all" | "question" | "approval" | "draft";
export type InboxPosition = { query: string; filter: RequestFilter; row: string; scroll: number };

export function filterRequests<T extends { title: string; item: PendingRequestItem; draft: string | null }>(
  rows: T[], filter: RequestFilter, query: string,
) {
  const words = query.normalize("NFKC").trim().toLowerCase().split(/\s+/);
  return rows.filter(({ item, draft, title }) => {
    if (filter === "draft" ? !draft : filter !== "all" && item.kind !== filter) return false;
    const text = title.normalize("NFKC").toLowerCase();
    return words.every(word => text.includes(word));
  });
}

// The sidebar is a five-item sample. Only an explicit inbox visit walks the index.
// Restart once on concurrent changes so removals can't silently truncate the tail.
export async function readRequestPages(
  page: (after?: PendingRequestItem) => Promise<PendingRequestIndex>,
  signal: AbortSignal,
  progress: (index: PendingRequestIndex) => void,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const items: PendingRequestItem[] = [];
    const ids = new Set<string>();
    let total: number | undefined;
    while (true) {
      signal.throwIfAborted();
      const result = await page(items.at(-1));
      signal.throwIfAborted();
      total ??= result.total;
      if (total !== result.total) break;
      for (const item of result.items) {
        const id = JSON.stringify([item.kind, item.run_id, item.request_id]);
        if (ids.has(id)) throw new Error("Repeated pending request");
        ids.add(id);
        items.push(item);
      }
      if (items.length === total) return { items, total };
      if (items.length > total || !result.items.length) break;
      progress({ items: items.slice(), total });
    }
  }
  throw new Error("Pending requests changed while loading");
}
