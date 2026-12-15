import assert from "node:assert/strict";
import test from "node:test";
import type { PendingRequestItem } from "@alcuin/contracts";
import { filterRequests, readRequestPages } from "./request-inbox-model.ts";
import { nextRequest, originHref, readRequestOrigin, requestHref, type RequestOrigin } from "./request-trip.ts";

const question: PendingRequestItem = {
  thread_id: "thread", run_id: "run", kind: "question", request_id: "id", requested_at: "2026-12-01T12:00:00Z",
};
const action: PendingRequestItem = { ...question, kind: "approval", task_id: "task" };
const target = requestHref(action);

test("an inbox scan restarts on a changed total and never combines two snapshots", async () => {
  const pages = [
    { items: [question], total: 2 }, { items: [action], total: 1 }, { items: [action], total: 1 },
  ];
  const cursors: (PendingRequestItem | undefined)[] = [];
  const result = await readRequestPages(async after => {
    cursors.push(after);
    return pages.shift()!;
  }, new AbortController().signal, () => {});
  assert.deepEqual(result, { items: [action], total: 1 });
  assert.deepEqual(cursors, [undefined, question, undefined]);
});

test("a repeated page or a closed inbox stops the scan", async () => {
  const controller = new AbortController();
  const page = { items: [question], total: 2 };
  await assert.rejects(readRequestPages(async () => page, controller.signal, () => {}), /Repeated/);
  await assert.rejects(readRequestPages(async () => {
    controller.abort();
    return page;
  }, controller.signal, () => assert.fail("published a cancelled response")), { name: "AbortError" });
});

test("local title search combines normalized terms with the current draft filter", () => {
  const rows = [
    { title: "Friday Ａ组", item: question, draft: "answer" },
    { title: "Friday A组", item: action, draft: null },
  ];
  assert.deepEqual(filterRequests(rows, "draft", "a组 FRIDAY"), [rows[0]]);
  assert.deepEqual(filterRequests(rows, "approval", "Friday"), [rows[1]]);
  assert.deepEqual(filterRequests(rows, "all", "answer"), []);
});

const origin: RequestOrigin = {
  workspaceId: "ws", agentId: "a&b", threadId: null, explicitAssistant: true,
  selection: { start: 1, end: 3, length: 8, direction: "backward" },
};

test("next request wraps, skips the current request, and survives removal from the queue", () => {
  assert.equal(target, "/studio?thread=thread&run=run&approval=id&task=task");
  assert.equal(requestHref(question), "/studio?thread=thread&run=run&question=id");
  assert.equal(nextRequest([question, action], target), question);
  assert.equal(nextRequest([question, action], requestHref(question)), action);
  assert.equal(nextRequest([question], target), question);
  assert.equal(nextRequest([action], target), undefined);
  assert.equal(nextRequest([], target), undefined);
});

test("a return path keeps the original assistant only for an explicit new chat", () => {
  assert.equal(originHref(origin), "/studio?thread=new&agent=a%26b");
  assert.equal(originHref({ ...origin, explicitAssistant: false }), "/studio?thread=new");
  assert.equal(originHref({ ...origin, threadId: "old&run=other" }), "/studio?thread=old%26run%3Dother");
});

test("a task visit stays tied to one task and returns to the original draft", () => {
  const target = requestHref({ thread_id: "other&run=r", task_id: "plan?1" });
  assert.equal(target, "/studio?thread=other%26run%3Dr&task=plan%3F1");
  const raw = JSON.stringify({ target, origin });
  assert.deepEqual(readRequestOrigin(raw, "ws", target), origin);
  assert.equal(readRequestOrigin(raw, "ws", requestHref({ thread_id: "other&run=r", task_id: "plan" })), null);
});

test("a tab bookmark is bound to the exact destination and workspace", () => {
  const raw = JSON.stringify({ target, origin });
  assert.deepEqual(readRequestOrigin(raw, "ws", target), origin);
  assert.equal(readRequestOrigin(raw, "ws2", target), null);
  assert.equal(readRequestOrigin(raw, "ws", requestHref(question)), null);
  for (const value of [null, "{", "null", JSON.stringify({ target, origin: { ...origin, agentId: [] } })]) {
    assert.equal(readRequestOrigin(value, "ws", target), null);
  }
});

test("a bookmark accepts only selection geometry within the draft", () => {
  const read = (props: object) => readRequestOrigin(JSON.stringify({
    target, origin: { ...origin, text: "ignored", selection: { ...origin.selection, ...props } },
  }), "ws", target);
  assert.deepEqual(read({ text: "ignored" }), origin);
  for (const props of [{ start: -1 }, { end: 0 }, { end: 10 }, { direction: "up" }, { length: 3.1 }]) {
    assert.equal(read(props)?.selection, undefined);
  }
});
