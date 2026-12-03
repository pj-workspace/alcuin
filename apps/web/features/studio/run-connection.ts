export type ConnectionPhase = "reconnecting" | "disconnected";

/** One read-only observer per run. Replayed data advances the cursor only after delivery. */
export function observeRun(options: {
  after: number;
  listen: (after: number, signal: AbortSignal, received: (sequence: number, terminal: boolean) => void, opened: () => void) => Promise<void>;
  reconcile: (signal: AbortSignal) => Promise<{ after: number; live: boolean }>;
  changed: (phase: ConnectionPhase | null) => void;
  delays?: readonly number[];
}) {
  const delays = options.delays ?? [1_000, 2_000, 4_000];
  const controller = new AbortController();
  let cursor = options.after;
  let terminal = false;
  let attempt = 0;
  let phase: ConnectionPhase | null = null;
  let busy = false;
  let finished = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function change(next: ConnectionPhase | null) {
    if (phase === next || controller.signal.aborted) return;
    phase = next;
    options.changed(next);
  }

  function schedule() {
    if (controller.signal.aborted || finished) return;
    const delay = delays[attempt++];
    change(delay === undefined ? "disconnected" : "reconnecting");
    if (delay !== undefined) timer = setTimeout(() => { void observe(true); }, delay);
  }

  async function read() {
    const result = await options.reconcile(controller.signal);
    if (controller.signal.aborted) return false;
    cursor = Math.max(cursor, result.after);
    if (terminal || !result.live) {
      finished = true;
      change(null);
      return false;
    }
    return true;
  }

  async function observe(readFirst: boolean) {
    if (busy || controller.signal.aborted || finished) return;
    busy = true;
    try {
      if (readFirst && !await read()) return;
      try {
        await options.listen(cursor, controller.signal, (sequence, isTerminal) => {
          if (controller.signal.aborted) return;
          if (sequence > cursor) attempt = 0;
          cursor = Math.max(cursor, sequence);
          terminal ||= isTerminal;
        }, () => change(null));
      } catch { /* Both EOF and transport failures need the durable receipt. */ }
      if (controller.signal.aborted) return;
      if (!await read()) return;
    } catch {
      if (terminal) {
        finished = true;
        change(null);
        return;
      }
    } finally { busy = false; }
    schedule();
  }

  return {
    start: () => observe(false),
    reconnect() {
      if (busy || !phase || finished || controller.signal.aborted) return;
      clearTimeout(timer);
      attempt = 0;
      change("reconnecting");
      void observe(true);
    },
    dispose() {
      clearTimeout(timer);
      controller.abort();
    },
    get finished() { return finished; },
  };
}
