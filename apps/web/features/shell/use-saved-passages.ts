"use client";

import { useEffect, useRef, useState } from "react";
import type { SavedPassage, SavedPassagePage } from "@alcuin/contracts";
import { alcuinApi } from "@/shared/lib/api";
import { matchesSavedPassage } from "../studio/save-passage";

type Page = SavedPassagePage & { query: string; failed?: boolean };
type Change = { state: "removing" | "removed" | "restoring" | "remove-failed" | "restore-failed"; passage: SavedPassage };

// No excerpt cache outside this dialog. A visit to the original carries only
// the selected ID and page depth, never the text of the results.
export function useSavedPassages(query: string | null, returnKey: string | null, returnDepth: number) {
  const [page, setPage] = useState<Page>();
  const [attempt, setAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [change, setChange] = useState<Change>();
  const pending = useRef<AbortController | null>(null);
  const removed = useRef(new Set<string>());
  const mutation = useRef<AbortController | null>(null);
  const current = query !== null && page?.query === query ? page : undefined;
  const changing = change?.state === "removing" || change?.state === "restoring";
  const restore = useRef({ key: returnKey, depth: returnDepth });

  useEffect(() => () => { mutation.current?.abort(); }, []);
  useEffect(() => {
    if (query === null) return;
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(async () => {
      const { key, depth } = restore.current;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      try {
        // Only replay pages the reader had already loaded before opening a source.
        const items: SavedPassage[] = [];
        let cursor: string | null = null;
        do {
          const batch: SavedPassagePage = await alcuinApi.searchSavedPassages(query, signal, cursor ?? undefined);
          signal.throwIfAborted();
          items.push(...batch.items);
          if (!batch.items.length || batch.next_cursor === cursor) { cursor = null; break; }
          cursor = batch.next_cursor;
        } while (cursor && key && items.length < depth && !items.some(item => "saved-" + item.id === key));
        // A removal can finish while a new filter is waiting on the network.
        setPage({ query, items: items.filter(item => !removed.current.has(item.id)), next_cursor: cursor });
      } catch {
        if (!controller.signal.aborted) setPage({ query, items: [], next_cursor: null, failed: true });
      }
    }, query ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      pending.current?.abort();
    };
  }, [query, attempt]);

  function reset() {
    restore.current = { key: null, depth: 0 };
    pending.current?.abort();
    setPage(undefined);
    setLoadingMore(false);
  }

  async function more() {
    if (!current?.next_cursor || loadingMore || changing) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoadingMore(true);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    try {
      const batch = await alcuinApi.searchSavedPassages(current.query, signal, current.next_cursor);
      signal.throwIfAborted();
      const seen = new Set(current.items.map(item => item.id));
      setPage({ query: current.query, next_cursor: batch.next_cursor,
        items: [...current.items, ...batch.items.filter(item => !seen.has(item.id))] });
    } catch {
      if (!controller.signal.aborted) setPage({ ...current, failed: true });
    } finally {
      if (!controller.signal.aborted) setLoadingMore(false);
    }
  }

  async function update(passage: SavedPassage, undo = false) {
    if (mutation.current || loadingMore) return;
    const controller = new AbortController();
    mutation.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    setChange({ state: undo ? "restoring" : "removing", passage });
    try {
      if (undo) {
        const preview = await alcuinApi.previewMessageReference(passage, signal);
        if (preview.excerpt !== passage.excerpt) throw new Error();
        const saved = await alcuinApi.savePassage(passage, signal);
        signal.throwIfAborted();
        if (!matchesSavedPassage(passage, passage.excerpt, saved)) throw new Error();
        removed.current.delete(saved.id);
        setChange(undefined);
        // Re-read the active filter. It may have changed during the request.
        reset();
        setAttempt(n => n + 1);
      } else {
        await alcuinApi.removeSavedPassage(passage.id, signal);
        signal.throwIfAborted();
        removed.current.add(passage.id);
        setChange({ state: "removed", passage });
        setPage(prev => prev && { ...prev, items: prev.items.filter(item => item.id !== passage.id) });
      }
    } catch {
      if (!controller.signal.aborted) setChange({ state: undo ? "restore-failed" : "remove-failed", passage });
    } finally {
      mutation.current = null;
    }
  }
  return { current, change, changing, loadingMore, more, update, reset, retry() { reset(); setAttempt(n => n + 1); } };
}
