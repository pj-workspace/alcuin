import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { Task } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function waitingTask(page: Page): Promise<Task> {
  const title = "Handover " + randomUUID().slice(0, 8);
  const thread = await page.request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title, context: {} },
  });
  expect(thread.ok()).toBe(true);
  const created = await page.request.post(api + "/threads/" + (await thread.json()).id + "/tasks", {
    headers, data: { goal: title, steps: [
      { title: "Identify the reader", description: "Ask my audience before drafting." },
      { title: "Draft the brief", description: "Write a short summary." },
    ] },
  });
  expect(created.ok()).toBe(true);
  const task: Task = await created.json();
  const start = await page.request.post(api + "/tasks/" + task.id + "/commands", {
    headers, data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
  });
  expect(start.ok()).toBe(true);
  const read = async (): Promise<Task> => (await page.request.get(api + "/tasks/" + task.id, { headers })).json();
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("waiting_for_user");
  return read();
}

async function cancel(page: Page, task: Task) {
  const response = await page.request.post(api + "/tasks/" + task.id + "/commands", {
    headers, data: { command: "cancel", expected_revision: task.revision, idempotency_key: "cleanup" },
  });
  expect(response.ok()).toBe(true);
}

async function disconnect(page: Page, task: Task) {
  const target = api + "/tasks/" + task.id;
  const writes: string[] = [];
  let broken = true;
  let streams = 0;
  let snapshots = 0;
  page.on("request", request => {
    if (request.method() === "POST" && /\/v1\/(tasks|runs)\//.test(request.url())) writes.push(request.url());
  });
  await page.route(target + "/events", route => {
    if (route.request().method() !== "GET") return route.continue();
    streams++;
    return broken ? route.abort("internetdisconnected") : route.continue();
  });
  await page.route(target, route => {
    // Let Studio hydrate the real task before breaking the stream and its fallback.
    if (!streams || route.request().method() !== "GET") return route.continue();
    snapshots++;
    return broken ? route.abort("internetdisconnected") : route.continue();
  });
  await page.goto("/studio?thread=" + task.thread_id + "&task=" + task.id);
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]`);
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-task-status", "waiting_for_user");
  // The SDK retries SSE first. Require a second snapshot attempt from the hook.
  await expect.poll(() => snapshots, { timeout: 20_000, intervals: [100] }).toBeGreaterThanOrEqual(2);
  return { canvas, writes, restore: () => { broken = false; }, counts: () => ({ streams, snapshots }) };
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(75_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
});

test("a browser coming online resumes task progress without replaying a command or answer", async ({ page, context }) => {
  const task = await waitingTask(page);
  const observer = await disconnect(page, task);
  const before = observer.counts();
  await context.setOffline(true);
  await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
  observer.restore();
  await context.setOffline(false);
  await expect.poll(() => observer.counts().streams, { timeout: 5_000 }).toBeGreaterThan(before.streams);
  expect(observer.counts().snapshots).toBeGreaterThan(before.snapshots);
  // A separate client completes the task lifecycle. Studio must learn via SSE.
  await cancel(page, task);
  await expect(observer.canvas).toHaveAttribute("data-task-status", "cancelled", { timeout: 15_000 });
  expect(observer.writes).toEqual([]);
});

test("switching conversations disposes the backoff timer and online listener", async ({ page, context }) => {
  const task = await waitingTask(page);
  await page.clock.install();
  const observer = await disconnect(page, task);
  await expect(page.locator(".workspace-frame:not([data-initial-sidebar])")).toBeVisible();
  const toggle = page.locator("header").getByRole("button", { name: "Toggle sidebar", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await page.locator("#workbench-sidebar").getByRole("button", { name: "Start new chat", exact: true }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === "new");
  await expect(observer.canvas).toHaveCount(0);
  const before = observer.counts();
  await context.setOffline(true);
  await context.setOffline(false);
  await page.clock.fastForward(16_000);
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await composer.fill("Separate draft");
  await expect(composer).toHaveValue("Separate draft");
  expect(observer.counts()).toEqual(before);
  expect(observer.writes).toEqual([]);
  await cancel(page, task);
});

test("an expired task permission removes the step and stops recovery", async ({ page, context }) => {
  const task = await waitingTask(page);
  const path = api + "/tasks/" + task.id;
  let denied = 0;
  await page.route(path + "/events", async route => {
    if (route.request().method() !== "GET") return route.continue();
    denied++;
    await route.fulfill({ status: 403, json: { detail: "private" } });
  });
  await page.clock.install();
  await page.goto("/studio?thread=" + task.thread_id + "&task=" + task.id);
  await expect(page.getByText(/This task could not be found in this conversation/)).toBeVisible();
  await expect(page.locator(`.task-canvas[data-task-id="${task.id}"]`)).toHaveCount(0);
  const initial = denied;
  expect(initial).toBeGreaterThan(0);
  await context.setOffline(true);
  await context.setOffline(false);
  await page.clock.fastForward(31_000);
  expect(denied).toBe(initial);
  await cancel(page, task);
});
