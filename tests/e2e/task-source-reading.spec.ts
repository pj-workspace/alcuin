import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { ExecutionEvent, Task } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function createCompletedTask(request: APIRequestContext, zh: boolean) {
  async function post(path: string, data?: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const source = await post("/knowledge/sources", { name: "Handover " + randomUUID() });
  const doc = await post(`/knowledge/sources/${source.id}/documents`, {
    title: zh ? "周六交班手册" : "Saturday handover handbook",
    content: zh ? "周六交班由值班负责人签字确认。" : "The duty lead signs the Saturday handover log.",
    metadata: { page_number: 1 },
  });
  expect(doc.indexed).toBe(true);
  const catalog = await request.get(api + "/extensions", { headers });
  expect(catalog.ok()).toBe(true);
  const tools = ["web.search", "knowledge.search"];
  const extensions = (await catalog.json() as Array<{
    manifest_id: string; manifest: { contributions: { tools?: { name: string }[] } };
  }>).filter(ext => ext.manifest.contributions.tools?.some(tool => tools.includes(tool.name))).map(ext => ext.manifest_id);
  const agent = await post("/agents", {
    slug: "task-reader-" + randomUUID(), definition: {
      identity: { name: "Handover editor" }, instructions: "Cite the source for each step.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
      tools, extensions, knowledge: [source.id],
    },
  });
  await post(`/agents/${agent.id}/publish`);
  const goal = zh ? "准备交班简报" : "Prepare a handover brief";
  const thread = await post("/threads", { agent_id: agent.id, title: goal });
  const created: Task = await post(`/threads/${thread.id}/tasks`, {
    goal, steps: [
      { title: zh ? "核对交班要求" : "Check the handover requirements", description: "Look up the Saturday handover policy." },
      { title: zh ? "确认平台能力" : "Confirm platform capabilities", description: "Cite the public platform overview." },
    ],
  });
  await post(`/tasks/${created.id}/commands`, {
    command: "start", expected_revision: created.revision, idempotency_key: randomUUID(),
  });
  async function read(): Promise<Task> {
    const response = await request.get(api + "/tasks/" + created.id, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
  const task = await read();
  const records = await Promise.all(task.plan.steps.map(async step => {
    const runId = step.attempts[0].run_id;
    const response = await request.get(api + "/runs/" + runId, { headers });
    expect(response.ok()).toBe(true);
    const { events } = await response.json() as { events: ExecutionEvent[] };
    const event = events.find(event => event.type === "citation.created" && event.payload.citation_id === "s1");
    if (!event) throw new Error("Step did not persist citation s1");
    expect(step.evidence).toContainEqual(expect.objectContaining({ kind: "citation", resource_id: event.id }));
    return { event, label: String(event.payload.label), snippet: String(event.payload.snippet), title: step.title, runId };
  }));
  expect(records[0].runId).not.toBe(records[1].runId);
  expect(records[0].snippet).not.toBe(records[1].snippet);
  return { task, records };
}

test("reads each Task step's own citation and returns to its evidence row", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { task, records } = await createCompletedTask(request, zh);
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=" + task.thread_id);
  const openResult = page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true });
  if (zh) await openResult.tap();
  else await openResult.press("Enter");
  const canvas = page.locator(".task-canvas");
  await expect(canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ })).toHaveAttribute("aria-selected", "true");
  await expect(canvas.locator(".task-result > header h3")).toBeFocused();
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  async function capture(name: string) {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    await info.attach(name, { path, contentType: "image/png" });
  }
  await expect(canvas.locator(".task-evidence-group")).toHaveCount(2);
  await expect(canvas.locator(".task-checkpoints")).not.toHaveAttribute("open");
  await capture("task-evidence-by-step");
  for (const [i, record] of records.entries()) {
    const row = canvas.locator(`li[data-kind="citation"][data-resource-id="${record.event.id}"] button[aria-haspopup="dialog"]`);
    await expect(canvas.locator(".task-evidence-group").filter({ has: page.locator(`li[data-resource-id="${record.event.id}"]`) })).toContainText(record.title);
    await expect(row).toBeVisible();
    const [origin] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/citation-origin")),
      row.click(),
    ]);
    expect(origin.ok()).toBe(true);
    expect(origin.request().postDataJSON()).toMatchObject({ run_id: record.runId, event_id: record.event.id });
    const dialog = page.locator("dialog.citation-origin-dialog");
    await expect(dialog).toContainText(record.snippet);
    await expect(dialog.locator(".citation-origin-question")).toContainText(record.title);
    if (i === 0) {
      const [passage] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith("/citation-passage")),
        dialog.getByRole("button", { name: zh ? "阅读上下文" : "Read in context", exact: true }).click(),
      ]);
      expect(passage.status()).toBe(200);
      expect(passage.request().postDataJSON()).toEqual({ run_id: record.runId, event_id: record.event.id });
      expect((await passage.json()).excerpt).toBe(record.snippet);
      await expect(dialog.locator(".citation-passage-text mark")).toHaveText(record.snippet);
      await capture("task-source-record");
      await page.keyboard.press("Escape");
    } else {
      await dialog.getByRole("button", { name: zh ? "返回原处" : "Go back", exact: true }).click();
    }
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
  }
  await canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ }).click();
  const result = canvas.locator(".task-result");
  for (const i of [1, 0]) {
    const record = records[i];
    const container = i ? result : result.locator(".task-result-step").filter({ hasText: record.title });
    if (!i) {
      const disclosure = container.getByRole("button", { name: new RegExp(record.title) });
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(container.locator(".citation-inline")).toHaveCount(0);
      if (zh) await disclosure.tap();
      else await disclosure.press("Enter");
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    }
    const marker = container.locator(".citation-inline").first();
    await marker.click();
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview).toContainText(record.snippet);
    await expect(preview).not.toContainText(records[1 - i].snippet);
    if (i === 1) {
      await preview.getByRole("button", { name: zh ? "查看检索记录" : "View retrieval record", exact: true }).click();
      const origin = page.locator("dialog.citation-origin-dialog");
      await expect(origin).toContainText(record.snippet);
      await origin.getByRole("button", { name: zh ? "在对话中查看" : "Show in conversation", exact: true }).click();
      const turn = page.locator('.conversation-turn[data-source-current="true"]');
      await expect(turn).toHaveAttribute("data-run-id", record.runId);
      await expect(turn).toBeFocused();
      if (zh) await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
      await page.getByRole("button", { name: zh ? "返回刚才的位置" : "Back to previous position", exact: true }).click();
      if (zh) await expect(page.locator("#mobile-canvas-tab")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#canvas-tab-task")).toHaveAttribute("aria-selected", "true");
      await expect(canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ })).toHaveAttribute("aria-selected", "true");
    } else {
      await capture("task-earlier-step-citation");
      await page.keyboard.press("Escape");
    }
    await expect(marker).toBeFocused();
    await expect(marker).toBeInViewport();
  }
  await expect(canvas.locator(".task-canvas-footer")).toBeHidden();
  await capture("task-step-results");
});
