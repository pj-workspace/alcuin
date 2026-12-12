"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { composerDrafts, type ComposerDraft } from "./composer-draft-store";
import { afterReplyState } from "./followup-stop-state";
import type { ThreadSessionState } from "./thread-session-reducer";

type Intent = {
  key: string;
  draft: ComposerDraft;
  threadId: string;
  runId: string;
  since: number;
};

/** The draft can survive a reload. Permission to send it cannot. */
export function useAfterReply({ state, draftKey, draft, eligible, send, notify }: {
  state: ThreadSessionState;
  draftKey: string;
  draft: ComposerDraft;
  eligible: boolean;
  send: (runId: string) => void;
  notify: () => void;
}) {
  const intent = useRef<Intent | null>(null);
  const [queued, setQueued] = useState(false);

  const cancel = useCallback(() => {
    if (!intent.current) return;
    intent.current = null;
    setQueued(false);
  }, []);

  function queue() {
    const threadId = state.thread?.id;
    const runId = state.activeRunId;
    const turn = state.turns.at(-1);
    if (!eligible || !threadId || !runId || !turn || intent.current || composerDrafts.read(draftKey) !== draft) return;
    const since = turn.events.reduce((cursor, event) => Math.max(cursor, event.sequence), 0);
    if (afterReplyState(state, threadId, runId, since) !== "running") return;
    intent.current = { key: draftKey, draft, threadId, runId, since };
    setQueued(true);
  }

  useLayoutEffect(() => {
    window.addEventListener("pagehide", cancel);
    window.addEventListener("offline", cancel);
    return () => {
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("offline", cancel);
    };
  }, [cancel]);

  useLayoutEffect(() => {
    const current = intent.current;
    if (!current) return;
    if (current.key !== draftKey) return cancel();
    // Compare the live store too: a change and a completion can be batched together.
    const intact = draft === current.draft && composerDrafts.read(draftKey) === current.draft;
    const status = eligible && intact
      ? afterReplyState(state, current.threadId, current.runId, current.since) : "blocked";
    if (status === "running") return;
    // Consume before dispatch so stream replay or a failed request can never resubmit it.
    cancel();
    if (status === "ready") send(current.runId);
    else notify();
  });

  return { queued, queue, cancel };
}
