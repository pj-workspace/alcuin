import assert from "node:assert/strict";
import test from "node:test";

import { parseSseBuffer, SseHttpError, streamJsonSse } from "./index.ts";

test("lost read access exposes only the HTTP status and is not retried", async () => {
  let requests = 0;
  await assert.rejects(streamJsonSse({
    url: "https://example.test/events", onEvent() { assert.fail(); },
    fetcher: async () => {
      requests++;
      return new Response("private detail", { status: 403 });
    },
  }), (err: unknown) => err instanceof SseHttpError && err.status === 403 && !err.message.includes("private"));
  assert.equal(requests, 1);
});

function response(...chunks: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

test("parses standard ids, event names, CRLF, and multiline JSON data", () => {
  const parsed = parseSseBuffer(
    ": heartbeat\r\nid: 7\r\nevent: message.delta\r\ndata: {\"delta\":\r\ndata: \"hello\"}\r\n\r\n",
  );
  assert.deepEqual(parsed.frames, [{
    kind: "event",
    id: "7",
    event: "message.delta",
    value: { delta: "hello" },
  }]);
  assert.equal(parsed.remainder, "");
});

test("reconnects with Last-Event-ID and suppresses replayed events", async () => {
  const calls: string[] = [];
  const values: number[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    calls.push(headers.get("Last-Event-ID") ?? "");
    if (calls.length === 1) return response('id: 1\ndata: {"value":1}\n\n');
    return response(
      'id: 1\ndata: {"value":1}\n\n',
      'id: 2\ndata: {"value":2}\n\n',
      "data: [DONE]\n\n",
    );
  };

  const result = await streamJsonSse({
    url: "https://alcuin.test/events",
    fetcher,
    reconnectDelayMs: 0,
    onEvent(value) {
      values.push((value as { value: number }).value);
    },
  });

  assert.deepEqual(calls, ["", "1"]);
  assert.deepEqual(values, [1, 2]);
  assert.deepEqual(result, { lastEventId: 2, reconnects: 1 });
});

test("accepts a protocol-specific terminal JSON event without a DONE sentinel", async () => {
  const result = await streamJsonSse({
    url: "https://alcuin.test/events",
    fetcher: async () => response('id: 4\ndata: {"type":"done"}\n\n'),
    onEvent() {},
    isTerminal(value) {
      return (value as { type?: string }).type === "done";
    },
  });
  assert.deepEqual(result, { lastEventId: 4, reconnects: 0 });
});

test("aborting an idle subscription cancels its body without another fetch", async () => {
  const controller = new AbortController();
  let cancelled = false;
  let opens = 0;
  let requests = 0;
  await assert.rejects(streamJsonSse({
    url: "https://alcuin.test/events",
    fetcher: async () => {
      requests++;
      return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
    },
    signal: controller.signal,
    onOpen() { opens++; queueMicrotask(() => controller.abort()); },
    onEvent() { assert.fail("an idle stream has no events"); },
  }), { name: "AbortError" });
  assert.equal(cancelled, true);
  assert.equal(opens, 1);
  assert.equal(requests, 1);
});
