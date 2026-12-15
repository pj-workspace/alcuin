import assert from "node:assert/strict";
import test from "node:test";

import {
  AlcuinApiError,
  createAlcuinClient,
  executionEventFromCanonicalFrame,
  executionEventFromChatFrame,
  taskEventFromCanonicalFrame,
} from "./index.ts";

test("checking a lost task receipt is read-only and replay is distinct from creation", async () => {
  const submission_id = "acf3c793-803e-4024-b7e3-f9c7570d0684";
  const payload = { goal: "Plan", submission_id };
  let writes = 0;
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (url, init) => {
      if (init?.method === "POST") {
        assert.deepEqual(JSON.parse(String(init.body)), payload);
        return Response.json({ id: "task" }, { status: ++writes === 1 ? 201 : 200 });
      }
      assert.equal(String(url), `https://agents.example.test/v1/threads/thr%2Ftest/task-submissions/${submission_id}`);
      assert.equal(init?.cache, "no-store");
      return Response.json({ task_id: "task" });
    },
  });
  assert.equal((await client.submitTask("thr/test", payload)).created, true);
  assert.equal((await client.checkTaskSubmission("thr/test", submission_id)).task_id, "task");
  assert.equal(writes, 1);
  assert.deepEqual(await client.submitTask("thr/test", payload), { created: false, task: { id: "task" } });
});

test("ordinary chat sends a predecessor only for an explicit follow-up", async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "accepted" }, { status: 202 });
    },
  });
  await client.createRun("thread", "First question");
  await client.createRun("thread", "New direction", [], { followupToRunId: "previous" });
  await client.createRun("thread", "Revised question", [], { revisesRunId: "origin" });
  await client.createRun("thread", "Compare those two", [], {
    followupToRunId: "completed", followupDelivery: "after_reply",
  });
  assert.equal("revises_run_id" in bodies[0]!, false);
  assert.deepEqual(bodies[2], { input: "Revised question", attachment_ids: [], revises_run_id: "origin" });
  assert.equal("followup_to_run_id" in bodies[0]!, false);
  assert.equal(bodies[1]!.followup_to_run_id, "previous");
  assert.equal("followup_delivery" in bodies[0]!, false);
  assert.equal("followup_delivery" in bodies[1]!, false);
  assert.deepEqual(bodies[3], {
    input: "Compare those two", attachment_ids: [], followup_to_run_id: "completed", followup_delivery: "after_reply",
  });
});

test("reply corrections send the exact assistant range without copying unrelated source data", async () => {
  const pointer = { thread_id: "thread", run_id: "r1", role: "assistant" as const, start: 6, end: 10, excerpt: "2 pm" };
  const selection = { ...pointer, thread_title: "not for this request", type: "message_reference", citation_markers: [] };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)), {
        input: "Sunday starts at 4 pm", attachment_ids: [], corrects_reply: pointer, model_override: "custom",
      });
      return Response.json({ id: "accepted" }, { status: 202 });
    },
  });
  await client.createRun("thread", "Sunday starts at 4 pm", [], { correctsReply: selection, modelOverride: "custom" });
});

test("answer updates send just the original receipt pointer and the new answer", async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "accepted" }, { status: 202 });
    },
  });
  const receipt = { run_id: "origin", event_id: "e1", input_id: "answer", question: "Private question" };
  await client.createRun("thread", "Team leads", [], { updatesAnswer: receipt });
  await client.createRun("thread", "What changed?");
  assert.deepEqual(bodies[0], { input: "Team leads", attachment_ids: [], updates_answer: { run_id: "origin", event_id: "e1" } });
  assert.equal("updates_answer" in bodies[1]!, false);
});

test("branching sends a reply boundary and stable request ID and reads scoped transcript pages", async () => {
  const requests: { path: string; method: string; body?: unknown }[] = [];
  const { signal } = new AbortController();
  const client = createAlcuinClient({ baseUrl: "https://example.test", workspaceId: "ws_1", fetch: async (url, init) => {
    assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_1");
    assert.equal(init?.signal, signal);
    assert.equal(init?.cache, "no-store");
    requests.push({ path: String(url).slice("https://example.test".length), method: init?.method ?? "GET",
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return Response.json(init?.method === "POST" ? { id: "branch" } : []);
  } });
  const selection = { run_id: "run_a", request_id: "retry-key", text: "client-supplied content" };
  assert.equal((await client.branchThread("source/1", selection, signal)).id, "branch");
  await client.branchThread("source/1", selection, signal);
  await client.getBranchHistory("branch", { after: 3, limit: 10 }, signal);
  const create = { path: "/v1/threads/source%2F1/branches", method: "POST", body: { run_id: "run_a", request_id: "retry-key" } };
  assert.deepEqual(requests, [create, create, { path: "/v1/threads/branch/branch-history?after=3&limit=10", method: "GET" }]);
});

test("getRun reads events after the supplied sequence and rejects invalid cursors", async () => {
  const calls: string[] = [];
  const { signal } = new AbortController();
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_review",
    fetch: async (url, init) => {
      assert.equal(init?.signal, signal);
      calls.push(String(url));
      return Response.json({ events: [] });
    },
  });
  assert.deepEqual((await client.getRun("run/1", signal, 7)).events, []);
  await client.getRun("run/1", signal, 0);
  await client.getRun("run/1", signal);
  for (const invalid of [-1, 1.5, NaN]) {
    await assert.rejects(client.getRun("run/1", signal, invalid), RangeError);
  }
  assert.deepEqual(calls, ["?after=7", "?after=0", ""].map(query => `https://agents.example.test/v1/runs/run%2F1${query}`));
});

test("listPendingRequests reads the current workspace index without caching", async () => {
  const { signal } = new AbortController();
  const signals: RequestInit["signal"][] = [];
  const index = { total: 1, items: [{ thread_id: "thread_1", run_id: "run_1", kind: "question",
    request_id: "inp_1", requested_at: "2026-12-03T00:00:00Z" }] };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_review",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://agents.example.test/v1/pending-requests");
      assert.equal(init?.method ?? "GET", "GET");
      signals.push(init?.signal);
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_review");
      return Response.json(index);
    },
  });
  assert.deepEqual(await client.listPendingRequests(), index);
  assert.deepEqual(await client.listPendingRequests(signal), index);
  assert.equal(signals[0], undefined);
  assert.equal(signals[1], signal);
});

test("listPendingRequests encodes both cursor fields and preserves the workspace total", async () => {
  const { signal } = new AbortController();
  const after = { requested_at: "2026-12-03T08:00:00.123456+08:00", request_id: "inp/a+b&c=#" };
  const urls: string[] = [];
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test/", workspaceId: "ws_review",
    fetch: async (url, init) => {
      urls.push(String(url));
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_review");
      return Response.json({ total: 72, items: [] });
    },
  });
  await client.listPendingRequests(signal, { limit: 1 });
  await client.listPendingRequests(signal, { after });
  assert.equal((await client.listPendingRequests(signal, { limit: 50, after })).total, 72);
  for (const limit of [0, 51, 1.5, NaN]) {
    await assert.rejects(client.listPendingRequests(signal, { limit }), RangeError);
  }
  const url = "https://agents.example.test/v1/pending-requests?";
  const cursor = "after_at=2026-12-03T08%3A00%3A00.123456%2B08%3A00&after_id=inp%2Fa%2Bb%26c%3D%23";
  assert.deepEqual(urls, [url + "limit=1", url + cursor, url + "limit=50&" + cursor]);
});

test("previewPendingRequest only reads the selected request and rejects a mismatched owner", async () => {
  const { signal } = new AbortController();
  const item = { thread_id: "thread_a", run_id: "run/1", kind: "question" as const, task_id: "task_1",
    request_id: "inp?a#1", requested_at: "2026-12-03T00:00:00Z" };
  const preview = { ...item, question: "Who will read this?" };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test/", workspaceId: "ws_review",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://agents.example.test/v1/runs/run%2F1/pending-requests/inp%3Fa%231?kind=question");
      assert.equal(init?.method ?? "GET", "GET");
      assert.equal(init?.body, undefined);
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_review");
      return Response.json(preview);
    },
  });
  assert.deepEqual(await client.previewPendingRequest(item, signal), preview);
  for (const other of [{ thread_id: "thread_b" }, { task_id: undefined }, { task_id: "task_b" }]) {
    await assert.rejects(client.previewPendingRequest({ ...item, ...other }, signal), /does not match/);
  }
});

test("listTaskActivity keeps the workspace, filter and opaque position on a fresh, cancellable read", async () => {
  const { signal } = new AbortController();
  const page = { open_count: 2, items: [], next_cursor: null };
  const urls: string[] = [];
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test/", workspaceId: "ws_plans",
    fetch: async (url, init) => {
      urls.push(String(url));
      assert.equal(init?.method ?? "GET", "GET");
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_plans");
      return Response.json(page);
    },
  });
  assert.deepEqual(await client.listTaskActivity({ signal }), page);
  await client.listTaskActivity({ scope: "finished", limit: 10, cursor: "a+b/==", signal });
  assert.deepEqual(urls, [
    "https://agents.example.test/v1/task-activity?scope=all&limit=20",
    "https://agents.example.test/v1/task-activity?scope=finished&limit=10&cursor=a%2Bb%2F%3D%3D",
  ]);
});

test("listTasks can request the current plan without fetching the thread's full history", async () => {
  const { signal } = new AbortController();
  const urls: string[] = [];
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_plans",
    fetch: async (url, init) => {
      urls.push(String(url));
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      return Response.json([]);
    },
  });
  await client.listTasks({ threadId: "thr_1", currentFirst: true, limit: 1, signal });
  await client.listTasks({ threadId: "thr_1", signal });
  assert.deepEqual(urls, [
    "https://agents.example.test/v1/tasks?thread_id=thr_1&current_first=true&limit=1",
    "https://agents.example.test/v1/tasks?thread_id=thr_1",
  ]);
});

test("listRuns reads workspace records and forwards cancellation", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const runs = [{ id: "run_1", thread_id: "thread_1", status: "completed" }];
  const controller = new AbortController();
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_records", fetch: async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(runs);
  } });
  assert.deepEqual(await client.listRuns(controller.signal), runs);
  assert.equal(calls[0].url, "https://agents.example.test/v1/runs");
  assert.equal(calls[0].init?.method ?? "GET", "GET");
  assert.equal(calls[0].init?.signal, controller.signal);
  assert.equal(new Headers(calls[0].init?.headers).get("X-Alcuin-Workspace"), "ws_records");
  assert.deepEqual(await client.listRuns(), runs);
  assert.equal(calls[1].init?.signal, undefined);
  assert.deepEqual(await client.listRuns(controller.signal, { needsAttention: true, before: "run/?#" }), runs);
  assert.equal(calls[2].url, "https://agents.example.test/v1/runs?needs_attention=true&before=run%2F%3F%23");
  assert.equal(calls[2].init?.signal, controller.signal);
  assert.equal(new Headers(calls[2].init?.headers).get("X-Alcuin-Workspace"), "ws_records");
});

test("citation preview and follow-up send only scoped event pointers in selection order", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_archive", fetch: async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({});
  } });
  const pointer = { run_id: "run-1", event_id: "evt-1" };
  const second = { ...pointer, event_id: "evt-2" };
  const forged = { ...pointer, snippet: "client text", locator: "https://client.invalid" };
  const controller = new AbortController();
  await client.previewCitation("thread/1", forged, controller.signal);
  await client.createRun("thread/1", "Compare these", [], { citationReferences: [second, forged] });
  assert.equal(calls[0]!.url, "https://agents.example.test/v1/threads/thread%2F1/citation-preview");
  assert.equal(calls[0]!.init?.signal, controller.signal);
  await client.citationOrigin("thread/1", forged, controller.signal);
  assert.equal(calls[2]!.url, "https://agents.example.test/v1/threads/thread%2F1/citation-origin");
  assert.equal(calls[2]!.init?.signal, controller.signal);
  assert.equal(calls[2]!.init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[2]!.init?.body)), pointer);
  await client.citationPassage("thread/1", forged, controller.signal);
  assert.equal(calls[3]!.url, "https://agents.example.test/v1/threads/thread%2F1/citation-passage");
  assert.equal(calls[3]!.init?.signal, controller.signal);
  assert.equal(calls[3]!.init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[3]!.init?.body)), pointer);
  for (const call of calls) assert.equal(new Headers(call.init?.headers).get("X-Alcuin-Workspace"), "ws_archive");
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), pointer);
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), { input: "Compare these", attachment_ids: [], citation_references: [second, pointer] });
});

test("rewrite preview and receipt read fresh run-scoped data; apply sends an empty POST", async () => {
  const preview = { artifact_id: "art_1", source_version: 2, replacement: "  **新段**  " };
  const receipt = { artifact_id: "art_1", applied_version: 3 };
  const responses = [preview, null, receipt, receipt];
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_edit",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(responses[calls.length - 1]);
    },
  });
  const runId = "run/1?#";
  const { signal } = new AbortController();
  assert.deepEqual(await client.rewritePreview(runId, signal), preview);
  assert.equal(await client.rewriteReceipt(runId, signal), null);
  assert.deepEqual(await client.applyRewrite(runId, signal), receipt);
  assert.deepEqual(await client.rewriteReceipt(runId, signal), receipt);

  const prefix = "https://agents.example.test/v1/runs/run%2F1%3F%23/";
  assert.deepEqual(calls.map(({ url }) => url), [
    prefix + "rewrite-preview", prefix + "rewrite-receipt", prefix + "apply-rewrite", prefix + "rewrite-receipt",
  ]);
  for (const { init } of calls) {
    assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_edit");
    assert.equal(init?.body, undefined);
  }
  for (const call of [calls[0], calls[1], calls[3]]) {
    assert.equal(call.init?.method ?? "GET", "GET");
    assert.equal(call.init?.cache, "no-store");
    assert.equal(call.init?.signal, signal);
  }
  assert.equal(calls[2].init?.method, "POST");
  assert.equal(calls[2].init?.signal, signal);
});

test("cancelRun requests server cancellation with workspace scope and returns the actual status", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const snapshot = { id: "run/1", status: "completed", events: [] };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_stop", fetch: async (url, init) => {
    calls.push({ url: String(url), init }); return Response.json(snapshot);
  } });
  const stopController = new AbortController();
  assert.deepEqual(await client.cancelRun("run/1", stopController.signal), snapshot);
  assert.equal(calls[0].init?.signal, stopController.signal);
  assert.equal(calls[0].url, "https://agents.example.test/v1/runs/run%2F1/cancel");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(new Headers(calls[0].init?.headers).get("X-Alcuin-Workspace"), "ws_stop");
  const controller = new AbortController();
  await client.getRun("run1", controller.signal);
  assert.equal(calls[1].init?.signal, controller.signal);
});

test("compact cancellation frames preserve intent and the actual terminal receipt", () => {
  const common = { eventId: "e1", runId: "r1", sequence: 7, timestamp: "2026-10-25T00:00:00Z" };
  const requested = executionEventFromChatFrame({ ...common, type: "cancel-requested", tool_in_flight: true });
  assert.equal(requested?.type, "run.cancel_requested");
  assert.deepEqual(requested?.payload, { tool_in_flight: true });
  const cancelled = executionEventFromChatFrame({ ...common, type: "cancelled", reason: "user_cancelled", external_actions_may_have_completed: true });
  assert.equal(cancelled?.type, "run.cancelled");
  assert.equal(cancelled?.id, "e1");
  assert.equal(cancelled?.sequence, 7);
  assert.deepEqual(cancelled?.payload, { reason: "user_cancelled", external_actions_may_have_completed: true });
});

test("question answers preserve workspace scope and both compact question frames", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_review", fetch: async (url, init) => {
    calls.push({ url: String(url), init }); return Response.json({ status: "answered" });
  } });
  await client.answerInput("run/1", "input/1", "Engineering");
  assert.equal(calls[0].url, "https://agents.example.test/v1/runs/run%2F1/inputs/input%2F1");
  assert.equal(new Headers(calls[0].init?.headers).get("X-Alcuin-Workspace"), "ws_review");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { answer: "Engineering", skip: false });
  const pointer = { thread_id: "visit", run_id: "hours", role: "assistant" as const, start: 2, end: 7, excerpt: "10 am" };
  const snapshot = { ...pointer, thread_title: "Private draft", citation_markers: [], created_at: "yesterday" };
  await client.answerInput("run/1", "input/1", "Registered members", false, snapshot);
  assert.deepEqual(JSON.parse(String(calls[1].init?.body)), {
    answer: "Registered members", skip: false, step_reference: pointer,
  });
  assert.throws(() => client.answerInput("run/1", "input/1", "", true, pointer));
  assert.throws(() => client.answerInput("run/1", "input/1", "Yes", false, { ...pointer, role: "user" }));
  assert.equal(calls.length, 2);
  await client.answerInput("run/1", "input/1", "Guests", false, { reply: snapshot });
  assert.deepEqual(JSON.parse(String(calls[2].init?.body)), {
    answer: "Guests", skip: false, reply_reference: pointer,
  });
  assert.throws(() => client.answerInput("run/1", "input/1", "", true, { reply: snapshot }));
  assert.throws(() => client.answerInput("run/1", "input/1", " ", false, { reply: snapshot }));
  assert.throws(() => client.answerInput("run/1", "input/1", "Yes", false, { reply: { ...pointer, role: "user" } }));
  const controller = new AbortController();
  await client.getAnswerReplyReference("run/1", "input/1", controller.signal);
  assert.equal(calls[3].url, calls[0].url + "/reply-reference");
  assert.equal(calls[3].init?.cache, "no-store");
  assert.equal(calls[3].init?.signal, controller.signal);
  assert.equal(new Headers(calls[3].init?.headers).get("X-Alcuin-Workspace"), "ws_review");
  const common = { eventId: "e1", runId: "r1", sequence: 2, timestamp: "2026-09-22T00:00:00Z", input_id: "inp1" };
  const question = executionEventFromChatFrame({ ...common, type: "input-required", question: "Audience?", options: ["Engineering"] });
  const answer = executionEventFromChatFrame({ ...common, type: "input-answered", answer: "Engineering", skip: false, has_reply_reference: true });
  assert.equal(answer?.payload.has_reply_reference, true);
  assert.equal(question?.type, "input.required");
  assert.equal(answer?.type, "input.answered");
  assert.equal(answer?.payload.input_id, "inp1");
  assert.equal(answer?.payload.answer, "Engineering");
  assert.equal(answer?.payload.runId, undefined);
});

test("approval notes and compact decision/receipt frames preserve exact call identity", async () => {
  let sent: unknown;
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_review", fetch: async (_input, init) => {
    sent = JSON.parse(String(init?.body));
    return Response.json({ status: "denied" });
  } });
  await client.decideApproval("run1", "apr1", "denied", "  Wrong target  ");
  assert.deepEqual(sent, { decision: "denied", note: "Wrong target" });
  await client.decideApproval("run1", "apr1", "denied", " Wrong target ", "  Use the second item.  ");
  assert.deepEqual(sent, { decision: "denied", note: "Wrong target", correction: "Use the second item." });
  assert.throws(() => client.decideApproval("run1", "apr1", "approved", undefined, "Try again"));
  assert.throws(() => client.decideApproval("run1", "apr1", "denied", undefined, "  "));
  const common = { eventId: "evt1", runId: "run1", sequence: 4, timestamp: "2026-09-22T00:00:00Z" };
  const decision = executionEventFromChatFrame({ ...common, type: "approval-decided", approval_id: "apr1", call_id: "call1", decision: "denied", note: "Wrong target" });
  assert.equal(decision?.type, "approval.decided");
  assert.deepEqual(decision?.payload, { approval_id: "apr1", call_id: "call1", decision: "denied", note: "Wrong target" });
  const receipt = executionEventFromChatFrame({ ...common, type: "tool-result", name: "records.update", call_id: "call1", status: "success" });
  assert.equal(receipt?.payload.call_id, "call1");
  assert.equal(receipt?.payload.status, "succeeded");
});

test("thread naming is explicit, scoped, abortable, and never starts a Run", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const controller = new AbortController();
  const thread = { id: "thread/1", title: "A useful title", title_status: "ready" };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_titles", fetch: async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json(thread);
  } });
  assert.deepEqual(await client.ensureThreadTitle("thread/1", controller.signal), thread);
  assert.equal((await client.getThreadTitle("thread/1", controller.signal)).title, thread.title);
  assert.deepEqual(calls.map((call) => [call.url, call.init?.method ?? "GET"]), [
    ["https://agents.example.test/v1/threads/thread%2F1/title/ensure", "POST"],
    ["https://agents.example.test/v1/threads/thread%2F1/title", "GET"],
  ]);
  for (const call of calls) {
    assert.equal(call.init?.signal, controller.signal);
    assert.equal(new Headers(call.init?.headers).get("X-Alcuin-Workspace"), "ws_titles");
    assert.equal(call.init?.body, undefined);
  }
  const original = "Release plan";
  assert.equal((await client.renameThread("thread/1", thread.title, original, controller.signal)).title, thread.title);
  const rename = calls.at(-1)!;
  assert.equal(rename.url, "https://agents.example.test/v1/threads/thread%2F1/title");
  assert.equal(rename.init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(rename.init?.body)), { title: thread.title, expected_title: original });
  assert.equal(rename.init?.signal, controller.signal);
  assert.equal(new Headers(rename.init?.headers).get("X-Alcuin-Workspace"), "ws_titles");
});

test("task proposals preserve workspace, model controls and abort without executing a Task", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const controller = new AbortController();
  const proposal = { goal: "Inspect a report", steps: [{ title: "Read", description: "Read the supplied report" }], model: "model-a", reasoning_effort: "low" };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_planning", fetch: async (input, init) => {
    calls.push({ url: String(input), init });
    return Response.json(proposal);
  } });
  const result = await client.proposeTaskPlan("thread/1", { goal: proposal.goal, model_override: "model-a", reasoning_effort: "low" }, controller.signal);
  assert.deepEqual(result, proposal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://agents.example.test/v1/threads/thread%2F1/task-plan-proposals");
  assert.equal(calls[0]!.init?.signal, controller.signal);
  assert.equal(new Headers(calls[0]!.init?.headers).get("X-Alcuin-Workspace"), "ws_planning");
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), { goal: proposal.goal, model_override: "model-a", reasoning_effort: "low" });
});

test("client creates and controls durable Tasks without exposing revision UI", async () => {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const task = { id: "task_test", revision: 2, status: "running" };
  const fetchMock: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(task);
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });

  await client.createTask("thr/test", {
    goal: "Prepare an evidence-backed brief",
    steps: [{ title: "Gather evidence" }, { title: "Draft brief" }],
  });
  await client.commandTask("task/test", {
    command: "pause",
    idempotency_key: "pause-1",
    expected_revision: 2,
    expected_status: "running",
  });

  assert.deepEqual(seen, [
    {
      url: "https://agents.example.test/v1/threads/thr%2Ftest/tasks",
      method: "POST",
      body: {
        goal: "Prepare an evidence-backed brief",
        steps: [{ title: "Gather evidence" }, { title: "Draft brief" }],
      },
    },
    {
      url: "https://agents.example.test/v1/tasks/task%2Ftest/commands",
      method: "POST",
      body: {
        command: "pause",
        idempotency_key: "pause-1",
        expected_revision: 2,
        expected_status: "running",
      },
    },
  ]);
});

test("Task SSE frames require the Workspace-scoped canonical envelope", () => {
  assert.deepEqual(taskEventFromCanonicalFrame({
    id: "tevt_1",
    workspace_id: "ws_test",
    task_id: "task_test",
    sequence: 3,
    type: "task.step.completed",
    timestamp: "2026-08-30T00:00:00Z",
    payload: { step_id: "step_1" },
  }), {
    id: "tevt_1",
    workspace_id: "ws_test",
    task_id: "task_test",
    sequence: 3,
    type: "task.step.completed",
    timestamp: "2026-08-30T00:00:00Z",
    payload: { step_id: "step_1" },
  });
  assert.equal(taskEventFromCanonicalFrame({ task_id: "task_test", sequence: 3 }), null);
});

function sseResponse(...frames: string[]) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

test("reading a document passage sends only the saved citation identity and keeps it out of caches", async () => {
  const pointer = { run_id: "run_a", event_id: "event_a", snippet: "client-side text" };
  const passage = { before: "Before. ", excerpt: "A saved sentence.", after: " After." };
  const signal = new AbortController().signal;
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_reader", fetch: async (url, init) => {
    assert.equal(String(url), "https://agents.example.test/v1/threads/thread%2Fa/citation-passage");
    assert.equal(init?.method, "POST");
    assert.equal(init?.cache, "no-store");
    assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_reader");
    assert.equal(init?.signal, signal);
    assert.deepEqual(JSON.parse(String(init?.body)), { run_id: "run_a", event_id: "event_a" });
    return Response.json(passage);
  } });
  assert.deepEqual(await client.citationPassage("thread/a", pointer, signal), passage);
});

test("citation history uses the bounded source-only endpoint with Workspace scope and encoded Run identity", async () => {
  let url = "";
  let workspace = "";
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_sources", fetch: async (input, init) => {
    url = String(input);
    workspace = new Headers(init?.headers).get("X-Alcuin-Workspace") ?? "";
    return Response.json([]);
  } });
  assert.deepEqual(await client.getRunCitations("run/sources"), []);
  assert.equal(url, "https://agents.example.test/v1/runs/run%2Fsources/citations");
  assert.equal(workspace, "ws_sources");
});

test("client scopes requests to its configured Workspace", async () => {
  const seen: Array<{ url: string; workspace: string | null }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), workspace: headers.get("X-Alcuin-Workspace") });
    return new Response(JSON.stringify({ workspace: { id: "ws_test" }, agents: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test/",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });

  await client.bootstrap();

  assert.deepEqual(seen, [{
    url: "https://agents.example.test/v1/bootstrap",
    workspace: "ws_test",
  }]);
});

test("client loads provider profiles and scopes model controls to one Run", async () => {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (String(input).endsWith("/v1/providers")) {
      return Response.json([{
        id: "deepseek",
        configured: true,
        base_url: "https://api.deepseek.com",
        default_model: "deepseek-v4-flash",
        protocol: "openai-compatible",
        input_modalities: ["text", "image"],
        models: [{
          id: "deepseek-v4-pro",
          label: "DeepSeek V4 Pro",
          tier: "pro",
          input_modalities: ["text"],
          reasoning_efforts: ["low", "medium", "high"],
        }],
      }]);
    }
    return Response.json({ id: "run_test" });
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });

  const providers = await client.listProviders();
  await client.createRun("thr_test", "Investigate", [], {
    providerOverride: "deepseek",
    modelOverride: "deepseek-v4-pro",
    reasoningEffort: "medium",
  });
  await client.createRun("thr_test", "Fast path", [], false);
  await client.createRun("thr_test", "Legacy default");

  assert.equal(providers[0]?.models[0]?.tier, "pro");
  assert.deepEqual(seen, [
    {
      url: "https://agents.example.test/v1/providers",
      method: "GET",
      body: undefined,
    },
    {
      url: "https://agents.example.test/v1/threads/thr_test/runs",
      method: "POST",
      body: {
        input: "Investigate",
        attachment_ids: [],
        provider_override: "deepseek",
        model_override: "deepseek-v4-pro",
        reasoning_effort: "medium",
      },
    },
    {
      url: "https://agents.example.test/v1/threads/thr_test/runs",
      method: "POST",
      body: {
        input: "Fast path",
        attachment_ids: [],
        thinking: false,
      },
    },
    {
      url: "https://agents.example.test/v1/threads/thr_test/runs",
      method: "POST",
      body: {
        input: "Legacy default",
        attachment_ids: [],
        thinking: true,
      },
    },
  ]);
});

test("createRun sends only saved artifact identity and expected version", async () => {
  const bodies: unknown[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "run_test" });
    },
  });
  const reference = { artifact_id: "art_1", expected_version: 3, content: "must not be submitted", sha256: "client-supplied" };
  await client.createRun("thr_test", "Revise the saved draft", [], { artifactReferences: [reference] });
  const passage = { ...reference, selection: { start: 1, end: 4, text: "forged" } };
  await client.createRun("thr_test", "Rewrite", [], { artifactReferences: [passage] });
  await client.createRun("thr_test", "No reference", [], { artifactReferences: [] });
  assert.deepEqual(bodies, [
    { input: "Revise the saved draft", attachment_ids: [], artifact_references: [{ artifact_id: "art_1", expected_version: 3 }] },
    { input: "Rewrite", attachment_ids: [], artifact_references: [{ artifact_id: "art_1", expected_version: 3, selection: { start: 1, end: 4 } }] },
    { input: "No reference", attachment_ids: [], artifact_references: [] },
  ]);
});

test("client manages staged Attachment resources without inline data", async () => {
  const seen: Array<{ url: string; method: string; contentType: string | null; body: BodyInit | null | undefined }> = [];
  const attachment = {
    id: "att_test",
    workspace_id: "ws_test",
    kind: "document",
    name: "brief.pdf",
    media_type: "application/pdf",
    size_bytes: 12_345,
    status: "ready",
    document: { format: "pdf", page_count: 3, extracted_chars: 4_200 },
    created_at: "2026-08-29T00:00:00Z",
    expires_at: "2026-08-29T01:00:00Z",
  };
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seen.push({ url, method: init?.method ?? "GET", contentType: headers.get("Content-Type"), body: init?.body });
    if (url.endsWith("/content")) return new Response("pdf-bytes", { headers: { "Content-Type": "application/pdf" } });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json(attachment);
  };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_test", fetch: fetchMock });
  const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });

  const uploaded = await client.uploadAttachment(file, "11c39e88-b7dc-4a30-a680-59e29aab08a2");
  const metadata = await client.getAttachment("att/test");
  const content = await client.getAttachmentContent("att/test");
  await client.deleteAttachment("att/test");

  assert.equal(uploaded.document?.page_count, 3);
  assert.equal(metadata.id, "att_test");
  assert.equal(await content.text(), "pdf-bytes");
  assert.deepEqual(seen.map((item) => [item.url, item.method]), [
    ["https://agents.example.test/v1/attachments", "POST"],
    ["https://agents.example.test/v1/attachments/att%2Ftest", "GET"],
    ["https://agents.example.test/v1/attachments/att%2Ftest/content", "GET"],
    ["https://agents.example.test/v1/attachments/att%2Ftest", "DELETE"],
  ]);
  const form = seen[0]?.body as FormData;
  assert.equal(seen[0]?.contentType, null, "browser must generate the multipart boundary");
  assert.equal(form.get("upload_id"), "11c39e88-b7dc-4a30-a680-59e29aab08a2");
  assert.equal((form.get("file") as File).name, "brief.pdf");
});

test("attachment passage requests keep the quote in the body and forward the workspace and cancellation", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const passage = { total: 2, occurrence: 2, before: "", match: "原文 片段", after: "", page_start: 3, page_end: 3 };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_read", fetch: async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(passage);
  } });
  const controller = new AbortController();
  assert.deepEqual(await client.findAttachmentPassage("att/scope", "原文 片段", 2, controller.signal), passage);
  const { url, init } = calls[0];
  assert.equal(url, "https://agents.example.test/v1/attachments/att%2Fscope/passages");
  assert.equal(init?.method, "POST");
  assert.equal(init?.signal, controller.signal);
  assert.equal(init?.cache, "no-store");
  assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_read");
  assert.deepEqual(JSON.parse(String(init?.body)), { quote: "原文 片段", occurrence: 2 });
  await client.findAttachmentPassage("att/scope", "some text");
  assert.equal(JSON.parse(String(calls[1].init?.body)).occurrence, 1);
});

test("preview and send a selected passage by attachment and character range only", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const pointer = { attachment_id: "att_1", start: 21, end: 42 };
  const snapshot = { ...pointer, type: "attachment_passage" as const, name: "review.pdf", source_message_id: "msg_original",
    before: "", match: "Source excerpt", after: "", sha256: "b".repeat(64), page_start: 3, page_end: 3 };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_read", fetch: async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json(String(url).endsWith("/passage-preview") ? snapshot : { id: "run_followup" });
  } });
  const controller = new AbortController();
  const preview = await client.previewAttachmentPassage("thr/test", snapshot, controller.signal);
  assert.deepEqual(preview, snapshot);
  await client.createRun("thr/test", "Explain this", [], { passageReference: preview });
  assert.equal(calls[0].init?.signal, controller.signal);
  assert.equal(calls[0].init?.cache, "no-store");
  assert.deepEqual(calls.map(({ url, init }) => [url, init?.method, new Headers(init?.headers).get("X-Alcuin-Workspace"), JSON.parse(String(init?.body))]), [
    ["https://agents.example.test/v1/threads/thr%2Ftest/passage-preview", "POST", "ws_read", pointer],
    ["https://agents.example.test/v1/threads/thr%2Ftest/runs", "POST", "ws_read", { input: "Explain this", attachment_ids: [], passage_reference: pointer }],
  ]);
});

test("reads a bounded page of a thread-bound attachment without caching", async () => {
  const signal = new AbortController().signal;
  const page = { start: 20, end: 23, total: 23, text: "A🌱B" };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_reader", fetch: async (url, init) => {
    assert.equal(String(url), "https://agents.example.test/v1/threads/thr%2Fa/attachments/att%2Fb/passage-source?offset=20");
    assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_reader");
    assert.equal(init?.signal, signal);
    assert.equal(init?.cache, "no-store");
    return Response.json(page);
  } });
  assert.deepEqual(await client.readAttachmentSource("thr/a", "att/b", 20, signal), page);
});

test("Attachment errors preserve the API detail for retry feedback", async () => {
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async () => Response.json(
      { detail: { code: "invalid_document", message: "The PDF could not be parsed" } },
      { status: 422 },
    ),
  });

  await assert.rejects(
    () => client.uploadAttachment(new File(["pdf"], "brief.pdf", { type: "application/pdf" }), crypto.randomUUID()),
    /The PDF could not be parsed/,
  );
});

test("client lists, opens, and saves editable Artifact resources", async () => {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const artifact = {
    id: "art_test",
    workspace_id: "ws_test",
    thread_id: "thr/test",
    source_run_id: "run_test",
    title: "Risk brief",
    kind: "document",
    content_type: "text/markdown",
    version: 3,
    content: "# Risk brief",
    created_at: "2026-08-29T00:00:00Z",
    updated_at: "2026-08-29T00:01:00Z",
  };
  const fetchMock: typeof fetch = async (input, init) => {
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (String(input).includes("/threads/")) return Response.json([artifact]);
    return Response.json(artifact);
  };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_test", fetch: fetchMock });

  await client.listArtifacts("thr/test", 20);
  await client.getArtifact("art/test");
  await client.updateArtifact("art/test", { expected_version: 2, title: "Risk brief", content: "# Risk brief" });

  assert.deepEqual(seen, [
    { url: "https://agents.example.test/v1/threads/thr%2Ftest/artifacts?limit=20", method: "GET", body: undefined },
    { url: "https://agents.example.test/v1/artifacts/art%2Ftest", method: "GET", body: undefined },
    { url: "https://agents.example.test/v1/artifacts/art%2Ftest", method: "PATCH", body: { expected_version: 2, title: "Risk brief", content: "# Risk brief" } },
  ]);
});

test("Artifact downloads return bytes, escape ids, and retain Workspace ownership", async () => {
  const seen: Array<{ url: string; workspace: string | null }> = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async (input, init) => {
      seen.push({ url: String(input), workspace: new Headers(init?.headers).get("X-Alcuin-Workspace") });
      return new Response(new Uint8Array([80, 75, 3, 4]), { headers: { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" } });
    },
  });
  const document = await client.downloadArtifact("art/test", "docx");
  assert.equal(document.type, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.deepEqual([...new Uint8Array(await document.arrayBuffer())], [80, 75, 3, 4]);
  assert.deepEqual(seen, [{ url: "https://agents.example.test/v1/artifacts/art%2Ftest/download?format=docx", workspace: "ws_test" }]);
});

test("Artifact download failures retain structured API errors", async () => {
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_other",
    fetch: async () => Response.json({ detail: { code: "artifact_not_found", message: "Artifact not found" } }, { status: 404 }),
  });
  await assert.rejects(() => client.downloadArtifact("art_test", "html"), (error) => error instanceof AlcuinApiError && error.status === 404 && error.message === "Artifact not found");
});

test("Artifact conflicts expose status and structured detail", async () => {
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async () => Response.json({
      detail: {
        code: "artifact_version_conflict",
        message: "Artifact changed since it was opened",
        current_version: 4,
      },
    }, { status: 409 }),
  });

  await assert.rejects(
    () => client.updateArtifact("art_test", { expected_version: 3, content: "local edit" }),
    (error) => error instanceof AlcuinApiError
      && error.status === 409
      && (error.detail as { current_version?: number }).current_version === 4,
  );
});

test("client rejects ambiguous connection configuration", () => {
  assert.throws(
    () => createAlcuinClient({ baseUrl: "agents.example.test", workspaceId: "ws_test" }),
    /http or https/,
  );
  assert.throws(
    () => createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: " " }),
    /workspaceId is required/,
  );
});

test("customization APIs persist next-turn context and verify plugin bytes", async () => {
  const seen: Array<{ url: string; method: string; body: unknown; contentType: string | null }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    seen.push({ url, method: init?.method ?? "GET", body: init?.body, contentType: headers.get("Content-Type") });
    if (url.endsWith("/v1/plugins/inspect")) return Response.json({ inspection_receipt: "alcpir1.signed.review", inspection_digest: "a".repeat(64), permissions_hash: "b".repeat(64), policy_revision: "plugin-install-policy-v1", expires_at: 1_800_000_000, inspection: { format: "cursor-plugin", name: "Example", version: "1.0.0", description: "", manifest: {}, skills: [], rules: [], mcp_servers: [], credential_variables: [], disabled_components: [], permissions: [], warnings: [], install_state: "ready_for_disabled_install" } });
    if (url.endsWith("/v1/plugins/install")) return Response.json({ skills: [], rules: [], plugin: { format: "cursor-plugin", name: "Example", version: "1.0.0" }, status: "installed_disabled", mcp_servers: [], mcp_install_state: "not_declared", disabled_components: [], warnings: [] });
    if (url.endsWith("/configuration")) return Response.json({ thread_id: "thr_test", workspace_id: "ws_test", agent_version_id: "agv_test", revision: 2, active_skill_version_ids: ["skv_test"], manual_rule_version_ids: [], created_at: "", updated_at: "" });
    return Response.json([]);
  };
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_test", fetch: fetchMock });

  await client.listSkills();
  await client.listRules();
  await client.updateThreadConfiguration("thr/test", { expected_revision: 1, active_skill_version_ids: ["skv_test"], manual_rule_version_ids: [] });
  const file = new File(["plugin"], "plugin.zip", { type: "application/zip" });
  const inspection = await client.inspectPluginPackage(file);
  await client.installPluginPackage(file, inspection.inspection_receipt);

  assert.deepEqual(seen.map((item) => [item.url, item.method]), [
    ["https://agents.example.test/v1/skills", "GET"],
    ["https://agents.example.test/v1/rules", "GET"],
    ["https://agents.example.test/v1/threads/thr%2Ftest/configuration", "PATCH"],
    ["https://agents.example.test/v1/plugins/inspect", "POST"],
    ["https://agents.example.test/v1/plugins/install", "POST"],
  ]);
  assert.equal(seen[2].body, JSON.stringify({ expected_revision: 1, active_skill_version_ids: ["skv_test"], manual_rule_version_ids: [] }));
  assert.equal(seen[3].contentType, null, "browser must generate the multipart boundary");
  assert.equal(seen[4].contentType, null, "browser must generate the multipart boundary");
  assert.equal((seen[4].body as FormData).get("inspection_receipt"), "alcpir1.signed.review");
  assert.equal((seen[4].body as FormData).get("inspection_digest"), null);
});

test("client reads Workspace-scoped thread messages and context traces", async () => {
  const seen: string[] = [];
  const controller = new AbortController();
  let messageSignal: AbortSignal | null | undefined;
  const fetchMock: typeof fetch = async (input, init) => {
    const url = String(input);
    seen.push(url);
    if (url.endsWith("/v1/threads/thr_test")) {
      return Response.json({
        thread: { id: "thr_test", workspace_id: "ws_test", agent_id: "agt_test" },
        messages: [],
        runs: [],
      });
    }
    if (url.includes("/v1/threads/thr_test/messages")) { messageSignal = init?.signal; return Response.json([]); }
    return Response.json({
      id: "ctx_test",
      workspace_id: "ws_test",
      thread_id: "thr_test",
      run_id: "run_test",
      agent_version_id: "agv_test",
      entries: [],
      estimated_input_tokens: 32,
      effective_budget_tokens: 8_192,
      message_sequence_through: 2,
      created_at: "2026-08-29T00:00:00Z",
    });
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });

  const thread = await client.getThread("thr_test");
  const messages = await client.listThreadMessages("thr_test", { after: 4, limit: 25, signal: controller.signal });
  const context = await client.getRunContext("run_test");

  assert.equal(thread.thread.id, "thr_test");
  assert.deepEqual(messages, []);
  assert.equal(messageSignal, controller.signal);
  assert.equal(context.id, "ctx_test");
  assert.deepEqual(seen, [
    "https://agents.example.test/v1/threads/thr_test",
    "https://agents.example.test/v1/threads/thr_test/messages?after=4&limit=25",
    "https://agents.example.test/v1/runs/run_test/context",
  ]);
});

test("client exposes immutable Agent versions and exact-version publishing", async () => {
  const seen: Array<{ url: string; method: string; body: unknown }> = [];
  const controller = new AbortController();
  const fetchMock: typeof fetch = async (input, init) => {
    if (String(input).endsWith("/versions/agv%2Fv2")) assert.equal(init?.signal, controller.signal);
    seen.push({
      url: String(input),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json({});
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });
  const definition: Parameters<typeof client.createAgentVersion>[1] = {
    schema_version: "2026-08-28",
    identity: { name: "Versioned Agent", description: "", icon: "spark" },
    instructions: "Keep every Thread pinned to an immutable Agent version.",
    model: { provider: "test", model: "test-model" },
    extensions: [],
    tools: [],
    knowledge: [],
    skills: [],
    rules: [],
    runtime: { adapter: "test", max_steps: 4 },
    policies: { mutating_tools: "ask", external_side_effects: "ask" },
    context_policy: {},
    output_schema: {},
    starter_prompts: [],
  };

  await client.listAgentVersions("agt/test");
  await client.getAgentVersion("agt/test", "agv/v2", controller.signal);
  await client.createAgentVersion("agt/test", definition);
  await client.publishAgentVersion("agt/test", "agv/v2");
  await client.publishAgent("agt/test");

  assert.deepEqual(seen, [
    {
      url: "https://agents.example.test/v1/agents/agt%2Ftest/versions",
      method: "GET",
      body: undefined,
    },
    {
      url: "https://agents.example.test/v1/agents/agt%2Ftest/versions/agv%2Fv2",
      method: "GET",
      body: undefined,
    },
    {
      url: "https://agents.example.test/v1/agents/agt%2Ftest/versions",
      method: "POST",
      body: { definition },
    },
    {
      url: "https://agents.example.test/v1/agents/agt%2Ftest/versions/agv%2Fv2/publish",
      method: "POST",
      body: undefined,
    },
    {
      url: "https://agents.example.test/v1/agents/agt%2Ftest/publish",
      method: "POST",
      body: undefined,
    },
  ]);
});

test("client can pin a new Thread to an explicit Agent version", async () => {
  const bodies: unknown[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({});
    },
  });

  await client.createThread("agt_test", { record_id: "rec_1" }, "agv_test_v1");
  await client.createThread("agt_test");
  await client.createThread();
  await client.createThread(undefined, { record_id: "rec_2" });

  assert.deepEqual(bodies, [
    {
      agent_id: "agt_test",
      context: { record_id: "rec_1" },
      agent_version_id: "agv_test_v1",
    },
    {
      agent_id: "agt_test",
      context: {},
    },
    { context: {} },
    { context: { record_id: "rec_2" } },
  ]);
});

test("canonical run stream preserves forward-compatible event names", async () => {
  const seen: Array<{ url: string; cursor: string | null }> = [];
  const fetchMock: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    seen.push({ url: String(input), cursor: headers.get("Last-Event-ID") });
    return sseResponse(
      'id: 5\nevent: runtime.observation\ndata: {"id":"evt_5","run_id":"run_test","sequence":5,"type":"runtime.observation","timestamp":"2026-08-29T00:00:00Z","payload":{"label":"Observed"}}\n\n',
      'id: 6\nevent: run.completed\ndata: {"id":"evt_6","run_id":"run_test","sequence":6,"type":"run.completed","timestamp":"2026-08-29T00:00:01Z","payload":{"status":"completed"}}\n\n',
    );
  };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: fetchMock,
  });
  const events: string[] = [];

  await client.streamRun("run_test", (event) => events.push(event.type), 4);

  assert.deepEqual(events, ["runtime.observation", "run.completed"]);
  assert.deepEqual(seen, [{
    url: "https://agents.example.test/v1/runs/run_test/events",
    cursor: "4",
  }]);
});

test("a caller managing Run recovery can observe availability and opt out of transport retries", async () => {
  const calls: string[] = [];
  const controller = new AbortController();
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_test",
    fetch: async (_input, init) => {
      assert.equal(init?.signal, controller.signal);
      assert.equal(new Headers(init?.headers).get("Last-Event-ID"), "5");
      calls.push("fetch");
      return sseResponse();
    },
  });
  await assert.rejects(client.streamRun("run_test", () => assert.fail(), 5, controller.signal, {
    maxReconnects: 0, onOpen: () => { calls.push("open"); },
  }), /ended before a terminal event/);
  assert.deepEqual(calls, ["fetch", "open"]);
});

test("canonical frame validation keeps unknown events and rejects malformed envelopes", () => {
  const event = executionEventFromCanonicalFrame({
    id: "evt_custom",
    run_id: "run_test",
    sequence: 9,
    type: "runtime.custom",
    timestamp: "2026-08-29T00:00:00Z",
    payload: { value: 1 },
  });

  assert.equal(event?.type, "runtime.custom");
  assert.equal(executionEventFromCanonicalFrame({ type: "runtime.custom" }), null);
});

test("explicit chat stream remains available for compatibility", async () => {
  let requestedUrl = "";
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test",
    workspaceId: "ws_test",
    fetch: async (input) => {
      requestedUrl = String(input);
      return sseResponse(
        'id: 1\ndata: {"eventId":"evt_1","runId":"run_test","sequence":1,"timestamp":"2026-08-29T00:00:00Z","type":"text-delta","textDelta":"Hello"}\n\n',
        'id: 2\ndata: {"eventId":"evt_2","runId":"run_test","sequence":2,"timestamp":"2026-08-29T00:00:01Z","type":"done"}\n\n',
      );
    },
  });
  const events: string[] = [];

  await client.streamRunChat("run_test", (event) => events.push(event.type));

  assert.equal(requestedUrl, "https://agents.example.test/v1/runs/run_test/events?protocol=chat");
  assert.deepEqual(events, ["message.delta", "run.completed"]);
});

test("chat completion provenance preserves only recorded public modes", () => {
  for (const mode of ["provider", "local_preview", "tool_receipt", "unrecognized", undefined]) {
    const event = executionEventFromChatFrame({ type: "done", mode });
    assert.deepEqual(event?.payload, { status: "completed", ...(mode && mode !== "unrecognized" ? { mode } : {}) });
  }
});

test("chat frames map back to canonical execution events", () => {
  assert.deepEqual(
    executionEventFromChatFrame({
      eventId: "evt_meta",
      runId: "run_1",
      sequence: 1,
      timestamp: "2026-08-28T00:00:00Z",
      type: "meta",
      provider: "deepseek",
      chatModel: "deepseek-v4-pro",
      runtime: "langgraph-react",
      thinking: true,
      reasoningEffort: "high",
      inputModalities: ["text"],
      attachmentCount: 0,
    }),
    {
      id: "evt_meta",
      run_id: "run_1",
      sequence: 1,
      timestamp: "2026-08-28T00:00:00Z",
      type: "run.started",
      payload: {
        provider: "deepseek",
        model: "deepseek-v4-pro",
        runtime: "langgraph-react",
        thinking: true,
        reasoning_effort: "high",
        input_modalities: ["text"],
        attachment_count: 0,
      },
    },
  );
  assert.deepEqual(
    executionEventFromChatFrame({
      eventId: "evt_1",
      runId: "run_1",
      sequence: 3,
      timestamp: "2026-08-28T00:00:00Z",
      type: "tool-result",
      name: "knowledge.search",
      status: "success",
      outputPreview: "Two sources found",
    }),
    {
      id: "evt_1",
      run_id: "run_1",
      sequence: 3,
      timestamp: "2026-08-28T00:00:00Z",
      type: "tool.completed",
      payload: {
        tool: "knowledge.search",
        status: "succeeded",
        result_summary: "Two sources found",
      },
    },
  );
});

test("startRealtimeVoice negotiates audio for a workspace thread and forwards cancellation", async () => {
  const controller = new AbortController();
  const answer = { sdp: "answer", model: "realtime" };
  const client = createAlcuinClient({
    baseUrl: "https://example.test", workspaceId: "ws-a",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://example.test/v1/media/realtime/sessions");
      assert.equal(init?.method, "POST");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws-a");
      assert.equal(init?.signal, controller.signal);
      assert.equal(init?.cache, "no-store");
      assert.deepEqual(JSON.parse(String(init?.body)), { thread_id: "thread-a", sdp: "offer" });
      return Response.json(answer);
    },
  });
  assert.deepEqual(await client.startRealtimeVoice("thread-a", "offer", controller.signal), answer);
});

test("an image edit sends the instruction to the selected thread and attachment exactly once", async () => {
  const prompt = "把杯子改成白色";
  const controller = new AbortController();
  const source = { thread_id: "conversation one", attachment_id: "photo one", name: "Cup.jpg", sha256: "a".repeat(64) };
  const output = { attachment: { id: "edit", generation: { model: "image-model", prompt, provider: "openai", source } }, model: "image-model", prompt };
  let calls = 0;
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (url, init) => {
      calls++;
      assert.equal(String(url), "https://agents.example.test/v1/threads/conversation%20one/attachments/photo%20one/image-edits");
      assert.equal(init?.method, "POST");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.signal, controller.signal);
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "workspace");
      assert.deepEqual(JSON.parse(String(init?.body)), { prompt });
      return Response.json(output, { status: 201 });
    },
  });
  assert.deepEqual(await client.editImage(source.thread_id, source.attachment_id, prompt, controller.signal), output);
  assert.equal(calls, 1);
});

test("image generation sends only the description and returns the saved attachment provenance", async () => {
  const prompt = "海上的灯塔\nA lighthouse at dusk";
  const model = "gpt-image-2.6-flare";
  const attachment = { id: "att_generated", generation: { provider: "openai", prompt, model } };
  const controller = new AbortController();
  const calls: Request[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_images",
    fetch: async (url, init) => {
      assert.equal(init?.signal, controller.signal);
      calls.push(new Request(url, init));
      return Response.json({ attachment, prompt, model }, { status: 201 });
    },
  });

  assert.deepEqual(await client.generateImage(prompt, controller.signal), { attachment, prompt, model });
  assert.equal(calls.length, 1);
  const [request] = calls;
  assert.equal(request!.url, "https://agents.example.test/v1/media/images");
  assert.equal(request!.method, "POST");
  assert.equal(request!.cache, "no-store");
  assert.equal(request!.headers.get("X-Alcuin-Workspace"), "ws_images");
  assert.equal(request!.headers.get("Content-Type"), "application/json");
  assert.deepEqual(await request!.json(), { prompt });
});

test("staged recovery requests metadata once, forwards an optional digest and preserves error status", async () => {
  const controller = new AbortController();
  const digest = "0a".repeat(32);
  const attachment = { id: "att/image ?", kind: "image" };
  const statuses = [200, 200, 404, 409, 410, 412];
  const calls: Request[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_images",
    fetch: async (url, init) => {
      assert.equal(init?.signal, controller.signal);
      calls.push(new Request(url, init));
      const status = statuses[calls.length - 1]!;
      return Response.json(status === 200 ? attachment : { detail: "Unavailable" }, { status });
    },
  });
  assert.deepEqual(await client.getStagedAttachment(attachment.id, controller.signal), attachment);
  assert.deepEqual(await client.getStagedAttachment(attachment.id, controller.signal, digest), attachment);
  for (const status of statuses.slice(2)) {
    await assert.rejects(client.getStagedAttachment(attachment.id, controller.signal, digest),
      (error: unknown) => error instanceof AlcuinApiError && error.status === status);
  }
  assert.equal(calls.length, statuses.length);
  for (const [index, request] of calls.entries()) {
    assert.equal(request.url, "https://agents.example.test/v1/attachments/att%2Fimage%20%3F?staged=true");
    assert.equal(request.method, "GET");
    assert.equal(request.body, null);
    assert.equal(request.cache, "no-store");
    assert.equal(request.headers.get("X-Alcuin-Workspace"), "ws_images");
    assert.equal(request.headers.get("X-Alcuin-Expected-SHA256"), index > 0 ? digest : null);
  }
});

test("message search sends literal text in a private workspace-scoped request", async () => {
  const signal = new AbortController().signal;
  const query = "交接 + 100% #draft?";
  const hit = { created_at: "2026-12-02T05:00:00Z", thread_id: "thr", thread_title: "Meeting", run_id: "run", role: "user", start: 0, end: Array.from(query).length, excerpt: query };
  let expectedBody: Record<string, unknown> = { query };
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_find",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://agents.example.test/v1/search/messages");
      assert.equal(init?.method, "POST");
      assert.deepEqual(JSON.parse(String(init?.body)), expectedBody);
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      assert.equal(new Headers(init.headers).get("X-Alcuin-Workspace"), "ws_find");
      return Response.json([hit]);
    },
  });
  assert.deepEqual(await client.searchMessages(query, signal), [hit]);
  expectedBody = { query, quotable_only: true };
  assert.deepEqual(await client.searchMessages(query, signal, { quotableOnly: true }), [hit]);
  expectedBody = { query, thread_id: "thr", quotable_only: true };
  assert.deepEqual(await client.searchMessages(query, signal, { threadId: "thr", quotableOnly: true }), [hit]);
  expectedBody = { query, thread_id: "" };
  await client.searchMessages(query, signal, { threadId: "" });
});

test("saved passages send just the pointer, keep filters private and remove only the bookmark", async () => {
  const signal = new AbortController().signal;
  const pointer = { thread_id: "thread", run_id: "run", role: "assistant" as const, start: 5, end: 7 };
  const passage = { ...pointer, id: "id/x", excerpt: "🌱叶", thread_title: "Plants",
    created_at: "2026-12-01T08:30:00Z", saved_at: "2026-12-02T08:30:00Z" };
  const calls: unknown[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_saved",
    fetch: async (url, init) => {
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws_saved");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.signal, signal);
      const path = String(url).slice("https://agents.example.test".length);
      calls.push([init.method, path, init.body && JSON.parse(String(init.body))]);
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return Response.json(path.endsWith("/search") ? { items: [passage], next_cursor: null } : passage);
    },
  });
  assert.deepEqual(await client.savePassage(passage, signal), passage);
  assert.deepEqual((await client.searchSavedPassages("", signal)).items, [passage]);
  await client.searchSavedPassages("🌱叶", signal, "before+opaque");
  await client.removeSavedPassage(passage.id, signal);
  await assert.rejects(client.removeSavedPassage("..", signal), TypeError);
  assert.deepEqual(calls, [
    ["POST", "/v1/saved-passages", pointer],
    ["POST", "/v1/saved-passages/search", { query: "" }],
    ["POST", "/v1/saved-passages/search", { query: "🌱叶", before: "before+opaque" }],
    ["DELETE", "/v1/saved-passages/id%2Fx", undefined],
  ]);
});

test("checking for corrections sends only the original passage pointer", async () => {
  const pointer = { thread_id: "a", run_id: "b", role: "assistant" as const, start: 7, end: 10 };
  const reference = { ...pointer, type: "message_reference", excerpt: "🚀选中", thread_title: "Archive", created_at: "2026-12-02T05:00:00Z" };
  const lookup = { reference, corrections: [{ run_id: "c", start: 8, end: 10, created_at: "2026-12-02T05:03:00Z", instruction: "调整" }] };
  const signal = new AbortController().signal;
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_quote",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://agents.example.test/v1/search/messages/corrections");
      assert.equal(init?.method, "POST");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.signal, signal);
      assert.equal(new Headers(init.headers).get("X-Alcuin-Workspace"), "ws_quote");
      assert.deepEqual(JSON.parse(String(init.body)), pointer);
      return Response.json(lookup);
    },
  });
  const draft = { ...reference, workspace_id: "other", corrections: lookup.corrections };
  assert.deepEqual(await client.listMessageCorrections(draft, signal), lookup);
});

test("message preview and createRun send only ordered source pointers", async () => {
  const pointer = { thread_id: "thr/source", run_id: "run-one", role: "assistant" as const, start: 7, end: 10 };
  const second = { ...pointer, run_id: "run-two", role: "user" as const };
  const snapshot = { ...pointer, type: "message_reference", excerpt: "🚀选中", thread_title: "Archive", created_at: "2026-12-02T05:00:00Z" };
  const forged = { ...snapshot, excerpt: "client text", thread_title: "client title", workspace_id: "other" };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const signal = new AbortController().signal;
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "ws_quote",
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(snapshot);
    },
  });
  assert.deepEqual(await client.previewMessageReference(forged, signal), snapshot);
  await client.createRun("thr/destination", "Compare", [], { messageReferences: [second, forged] });
  await client.createRun("destination", "Plain", [], { messageReferences: [] });
  assert.equal(calls[0]!.url, "https://agents.example.test/v1/search/messages/preview");
  assert.equal(calls[0]!.init?.signal, signal);
  assert.equal(calls[0]!.init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[0]!.init?.body)), pointer);
  assert.deepEqual(JSON.parse(String(calls[1]!.init?.body)), {
    input: "Compare", attachment_ids: [], message_references: [second, pointer],
  });
  assert.deepEqual(JSON.parse(String(calls[2]!.init?.body)), { input: "Plain", attachment_ids: [] });
  for (const call of calls) {
    assert.equal(call.init?.method, "POST");
    assert.equal(new Headers(call.init?.headers).get("X-Alcuin-Workspace"), "ws_quote");
  }
});

test("reviewing a draft quote reads only an operator-scoped window by pointer", async () => {
  const pointer = { thread_id: "source", run_id: "run", role: "assistant" as const, start: 1, end: 3 };
  const reference = { ...pointer, type: "message_reference" as const, excerpt: "🌿好", thread_title: "Review", created_at: "2026-12-02T08:00:00Z" };
  const context = { reference, before: "早", after: " 晚", has_earlier: true, has_later: false };
  const signal = new AbortController().signal;
  const client = createAlcuinClient({ baseUrl: "https://agents.example.test", workspaceId: "ws_quote",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://agents.example.test/v1/search/messages/context");
      assert.equal(init?.method, "POST");
      assert.equal(init?.cache, "no-store");
      assert.equal(init?.signal, signal);
      assert.equal(new Headers(init.headers).get("X-Alcuin-Workspace"), "ws_quote");
      assert.deepEqual(JSON.parse(String(init.body)), pointer);
      return Response.json(context);
    },
  });
  assert.deepEqual(await client.getMessageReferenceContext(reference, signal), context);
});

test("a public lookup sends only explicitly supplied search terms and is scoped to one run", async () => {
  const bodies: Record<string, unknown>[] = [];
  const client = createAlcuinClient({
    baseUrl: "https://agents.example.test", workspaceId: "workspace",
    fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "accepted" }, { status: 202 });
    },
  });
  await client.createRun("thread", "Compare with my private notes", [], { webQuery: "reading room hours" });
  await client.createRun("thread", "Summarize the conclusion");
  assert.equal(bodies[0]?.web_query, "reading room hours");
  assert.equal(bodies[0]?.input, "Compare with my private notes");
  assert.equal(Object.hasOwn(bodies[1]!, "web_query"), false);
});

test("compact chat reconstructs the bounded operator web lookup receipt", () => {
  for (const [outcome, status, count] of [
    ["results", "succeeded", 3], ["empty", "succeeded", 0],
    ["unavailable", "failed", 0], ["cancelled", "cancelled", 0],
  ]) {
    const frame = {
      type: "tool-result", name: "web.search", source: "user_web_query", call_id: "call",
      outcome, result_count: count, degraded: false, outputPreview: "private summary", arguments: "private query",
    };
    assert.deepEqual(executionEventFromChatFrame(frame)?.payload, {
      tool: "web.search", source: "user_web_query", call_id: "call", status, outcome, result_count: count, degraded: false,
    });
    assert.equal(executionEventFromChatFrame({ ...frame, result_count: "private detail" }), null);
    assert.equal(executionEventFromChatFrame({ ...frame, degraded: {} }), null);
  }
  const ordinary = executionEventFromChatFrame({ type: "tool-result", name: "web.search", status: "success", outputPreview: "summary" });
  assert.deepEqual(ordinary?.payload, { tool: "web.search", status: "succeeded", result_summary: "summary" });
});

test("historical task reads use the current workspace and can be cancelled on return", async () => {
  const { signal } = new AbortController();
  const client = createAlcuinClient({
    baseUrl: "https://alcuin.test", workspaceId: "ws1",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://alcuin.test/v1/tasks/task%2F1");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws1");
      assert.equal(init?.signal, signal);
      return Response.json({ id: "task/1" });
    },
  });
  assert.equal((await client.getTask("task/1", signal)).id, "task/1");
});

test("a complete step reply loads only its saved output and preserves exact Unicode text", async () => {
  const signal = new AbortController().signal;
  const reply = { thread_id: "thread/1", run_id: "r#1", message_id: "msg", text: "  🌍\r\n**原文**  " };
  const client = createAlcuinClient({
    baseUrl: "https://alcuin.test", workspaceId: "ws1",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://alcuin.test/v1/threads/thread%2F1/runs/r%231/reply");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws1");
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      return Response.json(reply);
    },
  });
  assert.deepEqual(await client.getThreadReply("thread/1", "r#1", signal), reply);
});

test("reply downloads preserve bytes and handle UTF-8 filenames without accepting paths", async () => {
  const { signal } = new AbortController();
  let header = `attachment; filename="reply.md"; filename*=UTF-8''${encodeURIComponent("项目小结.md")}`;
  const client = createAlcuinClient({
    baseUrl: "https://alcuin.test", workspaceId: "ws1",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://alcuin.test/v1/threads/thread%2F1/runs/run%231/reply/download?format=md&locale=zh");
      assert.equal(new Headers(init?.headers).get("X-Alcuin-Workspace"), "ws1");
      assert.equal(init?.signal, signal);
      assert.equal(init?.cache, "no-store");
      return new Response("exported reply", { headers: { "Content-Disposition": header } });
    },
  });
  const download = () => client.downloadReply("thread/1", "run#1", "md", "zh", signal);
  const result = await download();
  assert.equal(result.filename, "项目小结.md");
  assert.equal(await result.blob.text(), "exported reply");
  for (header of ["", "attachment; filename*=UTF-8''..%2Ffoo.md", 'attachment; filename="script.html"', "attachment; filename*=UTF-8''bad%ZZ.md"]) {
    assert.equal((await download()).filename, "Alcuin 回复.md");
  }
});

test("task downloads send only selected identities and ignore unsafe download names", async () => {
  const { signal } = new AbortController();
  const request = { title: "开放时间", plan_id: "plan1", locale: "zh" as const, format: "md" as const,
    steps: [{ step_id: "s3", run_id: "r3" }, { step_id: "s5", run_id: "r5" }] };
  let content = new Response("原文", { headers: { "Content-Type": "text/markdown; charset=utf-8",
    "Content-Disposition": "attachment; filename*=UTF-8''..%2Fhidden.md" } });
  const client = createAlcuinClient({ baseUrl: "https://alcuin.test", workspaceId: "workspace",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://alcuin.test/v1/tasks/task%2F%231/result/download");
      assert.equal(init?.method, "POST");
      assert.equal(init.cache, "no-store");
      assert.equal(init.signal, signal);
      assert.equal(new Headers(init.headers).get("X-Alcuin-Workspace"), "workspace");
      assert.deepEqual(JSON.parse(String(init.body)), request);
      return content;
    },
  });
  const draft = { ...request, goal: "private goal", steps: request.steps.map(step => ({ ...step, answer: "private" })) };
  const save = () => client.downloadTaskReport("task/#1", draft, signal);
  const { blob, filename } = await save();
  assert.equal(filename, "任务结果.md");
  assert.equal(await blob.text(), "原文");
  content = Response.json({ detail: "Step unavailable" }, { status: 409 });
  await assert.rejects(save(), e => e instanceof AlcuinApiError && e.status === 409);
  content = new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
  await assert.rejects(save(), /Invalid task document/);
});

test("a report previews decisions on demand and sends only the selected receipt keys", async () => {
  const { signal } = new AbortController();
  const receipt = { key: "a".repeat(64), step_id: "step", run_id: "run", status: "answered",
    prompt: "Which date?", answer: "Friday", at: null };
  const request = { title: "Schedule", plan_id: "plan/#", locale: "en" as const, format: "md" as const,
    steps: [{ step_id: "step", run_id: "run" }] };
  const bodies: unknown[] = [];
  const client = createAlcuinClient({ baseUrl: "https://alcuin.test", workspaceId: "workspace",
    fetch: async (url, init) => {
      assert.equal(init?.cache, "no-store");
      assert.equal(init.signal, signal);
      assert.equal(new Headers(init.headers).get("X-Alcuin-Workspace"), "workspace");
      if (init.method === "POST") {
        assert.equal(String(url), "https://alcuin.test/v1/tasks/t%2F1/result/download");
        bodies.push(JSON.parse(String(init.body)));
        return new Response("Schedule", { headers: { "Content-Type": "text/markdown" } });
      }
      assert.equal(String(url), "https://alcuin.test/v1/tasks/t%2F1/result/receipts?plan_id=plan%2F%23");
      return Response.json([receipt]);
    },
  });
  assert.deepEqual(await client.getTaskReportReceipts("t/1", "plan/#", signal), [receipt]);
  const draft = { ...request, receipts: [receipt], receipt_keys: [receipt.key] };
  await client.downloadTaskReport("t/1", draft, signal);
  await client.downloadTaskReport("t/1", { ...draft, receipt_keys: [] }, signal);
  assert.deepEqual(bodies, [{ ...request, receipt_keys: [receipt.key] }, request]);
});

test("unavailable saved replies surface the API error without offering an error document", async () => {
  const client = createAlcuinClient({
    baseUrl: "https://alcuin.test", workspaceId: "ws1",
    fetch: async () => Response.json({ detail: "Reply is not ready" }, { status: 409 }),
  });
  await assert.rejects(client.downloadReply("t", "r", "docx", "en"), e => e instanceof AlcuinApiError && e.status === 409);
});
