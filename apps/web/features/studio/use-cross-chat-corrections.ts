"use client";

import type { MessageCorrectionHit, MessageReferencePart } from "@alcuin/contracts";
import { useEffect, useState } from "react";
import { alcuinApi } from "@/shared/lib/api";
import { loadRunCitations } from "./citations/citation-access";
import { hasCitationReferences } from "./citations/citation-cache";
import { checkedCorrections, correctionPair, verifiedReply } from "./cross-chat-correction";
import type { ReplyCorrectionRecord } from "./reply-correction-history";

// Only mounted draft quotes and expanded sent quotes check another chat. Returning
// from another tab may bring new corrections. Keep an open review stable until it closes.
export function useCrossChatCorrections(part: MessageReferencePart | undefined, reviewing: boolean) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    part: MessageReferencePart; hits: MessageCorrectionHit[] | null;
  }>();
  useEffect(() => {
    if (!part || reviewing) return;
    let pending: AbortController | undefined;
    const check = async () => {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      const request = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
      try {
        const lookup = await alcuinApi.listMessageCorrections(part, request);
        request.throwIfAborted();
        setResult({ part, hits: checkedCorrections(part, lookup) ?? null });
      } catch {
        if (!controller.signal.aborted) setResult({ part, hits: null });
      }
    };
    const refresh = () => { if (document.visibilityState === "visible") void check(); };
    const timer = window.setTimeout(check, 0);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
      pending?.abort();
    };
  }, [part, attempt, reviewing]);
  return {
    hits: part && result?.part === part ? result.hits : undefined,
    retry() { setResult(undefined); setAttempt(n => n + 1); },
  };
}

export type ExternalSelection = { part: MessageReferencePart; hits: MessageCorrectionHit[] };

// Fetch only the pair on screen. A large list of edits must not fan out
// into a download of every reply or replay the source chat's tool events.
export function useCorrectionPair(selection?: ExternalSelection) {
  const [position, setPosition] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    part: MessageReferencePart; hit: MessageCorrectionHit; record: ReplyCorrectionRecord | null;
  }>();
  const part = selection?.part;
  const total = selection?.hits.length ?? 0;
  const index = position ?? total - 1;
  const hit = selection?.hits[index];
  useEffect(() => {
    if (!part || !hit) return;
    const controller = new AbortController();
    const request = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    async function read(threadId: string, runId: string) {
      const reply = await alcuinApi.getThreadReply(threadId, runId, request);
      request.throwIfAborted();
      if (!verifiedReply(reply, threadId, runId)) throw new Error("Unexpected reply");
      const events = hasCitationReferences(reply.text) ? await loadRunCitations(runId) : [];
      return { reply, events };
    }
    const fail = () => {
      if (!controller.signal.aborted) setResult({ part, hit, record: null });
    };
    request.addEventListener("abort", fail, { once: true });
    const timer = window.setTimeout(async () => {
      try {
        const [source, update] = await Promise.all([read(part.thread_id, part.run_id), read(part.thread_id, hit.run_id)]);
        request.throwIfAborted();
        const record = correctionPair(part, hit, source.reply, update.reply, [...source.events, ...update.events]);
        setResult({ part, hit, record: record ?? null });
      } catch {
        fail();
      } finally {
        request.removeEventListener("abort", fail);
      }
    }, 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [part, hit, attempt]);
  return {
    hit, index, total,
    record: result && result.part === part && result.hit === hit ? result.record : undefined,
    move(next: number) { setResult(undefined); setPosition(next); },
    retry() { setResult(undefined); setAttempt(n => n + 1); },
  };
}
