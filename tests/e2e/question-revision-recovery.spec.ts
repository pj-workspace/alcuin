import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { ExecutionEvent, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("an unavailable revision can be sent explicitly as a new message with its selected evidence", async ({ page, request, isMobile }) => {
  test.setTimeout(120_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const question = "When does the reading room open?";
  const revised = "When does it open on Saturday?";
  const parked = "Remind me to request the archive catalogue.";
  const chatAgent = await request.post(api + "/studio/chat-agent", { headers });
  expect(chatAgent.ok()).toBe(true);
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await chatAgent.json()).id, title: "Reading room opening hours",
  } });
  expect(created.ok()).toBe(true);
  const threadUrl = api + "/threads/" + (await created.json()).id;
  const runsUrl = threadUrl + "/runs";
  async function messages(): Promise<ThreadMessage[]> {
    const detail = await request.get(threadUrl, { headers });
    expect(detail.ok()).toBe(true);
    return (await detail.json()).messages;
  }
  async function completed(runId: string) {
    async function read() {
      const detail = await request.get(api + "/runs/" + runId, { headers });
      expect(detail.ok()).toBe(true);
      return await detail.json() as Run & { events: ExecutionEvent[] };
    }
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
    return read();
  }
  const seed = await request.post(runsUrl, { headers, data: {
    input: question, web_query: "City Archives Saturday hours, visitor bulletin CA-" + randomUUID().slice(0, 8).toUpperCase(),
  } });
  expect(seed.status()).toBe(202);
  const original = await completed((await seed.json()).id);
  const citation = original.events.find(event => event.type === "citation.created")!;
  expect(citation.payload.label).toBe("City Archives visiting hours");
  const pointers = [{ run_id: original.id, event_id: citation.id }];
  const before = await messages();

  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + original.thread_id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await editor.fill(parked);
  const turn = page.locator(`.conversation-turn[data-run-id="${original.id}"]`);
  await turn.getByRole("button", { name: label("Revise question", "改问"), exact: true }).click();
  await editor.fill(revised);
  await page.getByRole("button", { name: label("Reuse sources", "沿用原引用") }).click();
  await page.getByRole("button", { name: /^City Archives visiting hours/, pressed: false }).click();
  const review = page.getByRole("button", { name: label("Review question sources", "查看提问来源") });
  await expect(review).toContainText("City Archives visiting hours");
  const bodies: Record<string, unknown>[] = [];
  page.on("request", req => {
    if (req.url() === runsUrl && req.method() === "POST") bodies.push(req.postDataJSON());
  });
  await page.route(runsUrl, async route => {
    if (route.request().method() !== "POST" || !route.request().postDataJSON()?.revises_run_id) return route.continue();
    await route.fulfill({ status: 422, json: { detail: {
      code: "question_revision_unavailable", message: "The original question is unavailable.",
    } } });
  });
  await page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }).click();
  const fallback = page.getByRole("button", { name: label("Send as a new message", "作为新消息发送"), exact: true });
  await expect(fallback).toBeVisible();
  await expect(editor).toHaveValue(revised);
  await expect(review).toContainText("City Archives visiting hours");
  expect(await messages()).toEqual(before);
  expect(bodies).toEqual([expect.objectContaining({ input: revised, revises_run_id: original.id, citation_references: pointers })]);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await fallback.click();
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toMatchObject({ input: revised, citation_references: pointers });
  expect(bodies[1]).not.toHaveProperty("revises_run_id");
  expect(bodies[1]).not.toHaveProperty("web_query");
  const sent = await completed((await accepted.json()).id);
  const after = await messages();
  expect(after.filter(m => m.run_id !== sent.id)).toEqual(before);
  const message = after.find(m => m.role === "user" && m.run_id === sent.id)!;
  expect(message.parts.some(p => p.type === "question_revision")).toBe(false);
  expect(message.parts).toContainEqual(expect.objectContaining({ type: "citation_reference", ...pointers[0] }));
  await expect(editor).toHaveValue(parked);
  await expect(review).toBeHidden();
  await expect(page.getByRole("group", { name: label("Revising a question", "正在改问") })).toBeHidden();
});
