import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import type { Task, TaskStepDraft } from "../../packages/contracts/src/platform";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function createThread(page: Page, title: string): Promise<string> {
  const response = await page.request.post(api + "/threads", {
    headers, data: { agent_id: "agt_operations", title, context: {} },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).id;
}

async function readTask(page: Page, id: string): Promise<Task> {
  const response = await page.request.get(api + "/tasks/" + id, { headers });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function startTask(page: Page, thread: string, goal: string, steps: TaskStepDraft[]) {
  const response = await page.request.post(`${api}/threads/${thread}/tasks`, { headers, data: { goal, steps } });
  expect(response.ok()).toBe(true);
  const task: Task = await response.json();
  const start = await page.request.post(`${api}/tasks/${task.id}/commands`, {
    headers, data: { command: "start", expected_revision: task.revision, idempotency_key: "start" },
  });
  expect(start.ok()).toBe(true);
  return task.id;
}

async function waitForStatus(page: Page, id: string, status: Task["status"]) {
  await expect.poll(async () => (await readTask(page, id)).status, { timeout: 25_000 }).toBe(status);
  return readTask(page, id);
}

function trackSubmissions(page: Page) {
  const paths: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST" && /^\/v1\/(threads\/[^/]+\/(runs|tasks)|tasks\/[^/]+\/commands|runs\/[^/]+\/(inputs|approvals)\/[^/]+)$/.test(path)) {
      paths.push(path);
    }
  });
  return paths;
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + ".png"), animations: "disabled", scale: "css" });
}

async function openTasks(page: Page, scope: "In progress" | "Finished") {
  await expect(page.locator(".workspace-frame:not([data-initial-sidebar])")).toBeVisible();
  const toggle = page.locator("header").getByRole("button", { name: "Toggle sidebar", exact: true });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await page.locator("#workbench-sidebar").getByRole("button", { name: "Tasks", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Tasks", exact: true });
  const filter = dialog.getByRole("button", { name: scope, exact: true });
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  return dialog;
}

async function visit(page: Page, dialog: Locator, task: Task, mobile: boolean) {
  const row = dialog.getByRole("link", { name: task.goal });
  if (mobile) await row.tap();
  else await row.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(url => url.pathname === "/studio"
    && url.searchParams.get("thread") === task.thread_id && url.searchParams.get("task") === task.id);
  const canvas = page.locator(`.task-canvas[data-task-id="${task.id}"]:visible`);
  await expect(canvas.getByRole("heading", { name: task.goal, exact: true })).toBeInViewport();
  return canvas;
}

test.beforeEach(async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
});

test("Finished opens the older result in a conversation and returns to an unsent draft elsewhere", async ({ page, isMobile }, info) => {
  const token = randomUUID().slice(0, 8);
  const thread = await createThread(page, "Project briefs " + token);
  const first = await startTask(page, thread, "Review milestones " + token, [{ title: "Summarize milestones" }]);
  const older = await waitForStatus(page, first, "completed");
  const second = await startTask(page, thread, "Review risks " + token, [{ title: "Summarize risks" }]);
  const newer = await waitForStatus(page, second, "completed");
  const other = await createThread(page, "Notes " + token);
  const submissions = trackSubmissions(page);
  const lookup = page.waitForRequest(req => {
    const url = new URL(req.url());
    return url.pathname === "/v1/tasks" && url.searchParams.get("thread_id") === other;
  });
  await page.goto("/studio?thread=" + other);
  const params = new URL((await lookup).url()).searchParams;
  expect(params.get("limit")).toBe("1");
  expect(params.get("current_first")).toBe("true");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  const draft = "Check with the team before sharing " + token;
  await composer.fill(draft);

  const dialog = await openTasks(page, "Finished");
  await expect(dialog.getByRole("link", { name: older.goal })).toBeVisible();
  await expect(dialog.getByRole("link", { name: newer.goal })).toBeVisible();
  await capture(page, info, "finished-tasks");
  const canvas = await visit(page, dialog, older, isMobile);
  await expect(canvas.getByRole("tab", { name: "Result", exact: true })).toHaveAttribute("aria-selected", "true");
  const run = older.plan.steps[0].attempts[0].run_id;
  const reply = canvas.locator(`.task-result[data-completed] [data-step-reply="${run}"]`);
  await expect(reply).toHaveAccessibleName(/Summarize milestones/);
  await expect(reply.locator(".markdown-artifact")).toContainText(/\S/);
  await capture(page, info, "earlier-task-result");
  await canvas.getByRole("button", { name: "Back to current task" }).click();
  await expect(page.locator(`.task-canvas[data-task-id="${newer.id}"]:visible`)).toContainText(newer.goal);
  await expect(page).toHaveURL(url => url.searchParams.get("task") === newer.id);
  await page.locator("#canvas-tab-artifact").click();
  const repeat = await openTasks(page, "Finished");
  await visit(page, repeat, newer, isMobile);
  await expect(page.locator("#canvas-tab-task")).toHaveAttribute("aria-selected", "true");
  const reopened = await openTasks(page, "Finished");
  await visit(page, reopened, older, isMobile);
  await expect(reply).toBeVisible();
  await page.getByRole("link", { name: /^Back to draft/ }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === other && !url.searchParams.has("task"));
  await expect(composer).toHaveValue(draft);
  expect(submissions).toEqual([]);
});

test("In progress opens a pending step without answering and Finished preserves the one submitted answer", async ({ page, isMobile }, info) => {
  const token = randomUUID().slice(0, 8);
  const thread = await createThread(page, "Handover " + token);
  const id = await startTask(page, thread, "Prepare a handover brief " + token, [
    { title: "Identify the reader", description: "Ask my audience before drafting." },
    { title: "Draft the brief", description: "Write a short summary." },
  ]);
  const waiting = await waitForStatus(page, id, "waiting_for_user");
  const input = waiting.clarifications?.find(item => item.status === "pending");
  if (!input) throw new Error("Missing pending question");
  const other = await createThread(page, "Other work " + token);
  const submissions = trackSubmissions(page);
  await page.goto("/studio?thread=" + other);
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  const draft = "Draft to resume " + token;
  await composer.fill(draft);
  const dialog = await openTasks(page, "In progress");
  await expect(dialog.getByRole("link", { name: waiting.goal })).toBeVisible();
  await capture(page, info, "open-tasks");
  const canvas = await visit(page, dialog, waiting, isMobile);
  const card = canvas.locator(`.agent-question[data-question-id="${input.id}"]`);
  await expect(card.locator(".agent-question-prompt")).toBeInViewport();
  await expect(card).toContainText(input.question);
  await capture(page, info, "task-question");
  await card.getByRole("button", { name: "Add details" }).click();
  const answer = "Team leads only " + token;
  await card.getByRole("textbox").fill(answer);
  expect((await readTask(page, id)).status).toBe("waiting_for_user");
  expect(submissions).toEqual([]);
  await card.getByRole("button", { name: "Answer and continue", exact: true }).click();
  const done = await waitForStatus(page, id, "completed");
  expect(done.clarifications).toEqual([expect.objectContaining({ id: input.id, status: "answered", answer })]);

  // A return trip in the same tab must not replay the old question landing.
  await page.getByRole("link", { name: /^Back to draft/ }).click();
  await expect(composer).toHaveValue(draft);
  const finished = await openTasks(page, "Finished");
  const result = await visit(page, finished, done, isMobile);
  await expect(result.getByRole("tab", { name: "Result", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.reload();
  await expect(result.getByRole("tab", { name: "Result", exact: true })).toHaveAttribute("aria-selected", "true");
  const history = result.locator("[data-result-decisions]");
  await history.getByRole("button", { name: /Your questions and answers/ }).click();
  const receipt = history.locator(`[data-result-input="${input.id}"]`);
  await expect(receipt).toContainText(input.question);
  await expect(receipt).toContainText(answer);
  await capture(page, info, "task-answer-receipt");
  expect(submissions).toEqual([`/v1/runs/${input.run_id}/inputs/${input.id}`]);
});

test("approval links open the right action and a mismatched task never falls back to a different plan", async ({ page, isMobile }, info) => {
  const token = randomUUID().slice(0, 8);
  const thread = await createThread(page, "Review " + token);
  const id = await startTask(page, thread, "Review INC-104 and prepare a status change " + token, [
    { title: "Check the incident", description: "Review the latest metrics for INC-104." },
    { title: "Update the incident", description: "Update INC-104 to monitoring." },
  ]);
  const request = await waitForStatus(page, id, "waiting_for_approval");
  const other = await createThread(page, "Elsewhere " + token);
  const otherId = await startTask(page, other, "Different task " + token, [{ title: "Summarize milestones" }]);
  await waitForStatus(page, otherId, "completed");
  const submissions = trackSubmissions(page);
  await page.goto(`/studio?thread=${other}&task=${id}`);
  await expect(page.getByText(/This task could not be found in this conversation/)).toBeVisible();
  await expect(page.locator(".task-canvas:visible")).toHaveCount(0);
  const dialog = await openTasks(page, "In progress");
  const canvas = await visit(page, dialog, request, isMobile);
  const card = canvas.locator(`.action-confirmation[data-approval-id="${request.approvals![0].id}"]`);
  await expect(card).toBeInViewport();
  await expect(card.getByRole("button", { name: "Allow once" })).toBeEnabled();
  await capture(page, info, "task-approval");
  expect((await readTask(page, id)).status).toBe("waiting_for_approval");
  expect(submissions).toEqual([]);
  const stopped = await page.request.post(api + "/tasks/" + id + "/commands", {
    headers, data: { command: "cancel", expected_revision: request.revision, idempotency_key: "cleanup" },
  });
  expect(stopped.ok()).toBe(true);
});

test("updates don't move the focused task, failed pagination is retriable and permission loss clears the list", async ({ page }) => {
  let revision = 0, attempts = 0;
  const item = (id: string, title: string) => ({
    task_id: id, thread_id: "thread", title, total_steps: 3, completed_steps: 1, current_step_title: "Check opening hours",
    updated_at: "2026-10-11T15:05:00+00:00", status: "running",
  });
  const first = item("first", "Prepare a museum visit");
  const newer = item("second", "Check train schedules");
  const older = item("older", "Find a restaurant");
  await page.route("**/v1/task-activity?*", route => {
    const params = new URL(route.request().url()).searchParams;
    if (revision === 2) return route.fulfill({ status: 403, json: {} });
    const next = params.get("cursor") === "p2";
    if (next && !attempts++) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { open_count: 3, next_cursor: next ? null : "p2",
      items: next ? [first, older] : revision === 1 ? [newer, first] : [first] } });
  });
  await page.goto("/studio?thread=new");
  const dialog = await openTasks(page, "In progress");
  const original = dialog.getByRole("link", { name: /Prepare a museum/ });
  await expect(original).toContainText("Check opening hours");
  await dialog.press("ArrowDown");
  await expect(original).toBeFocused();
  revision = 1;
  const latest = dialog.getByRole("button", { name: "Show latest" });
  await expect(latest).toBeVisible({ timeout: 9_000 });
  await expect(original).toBeFocused();
  await expect(dialog.getByRole("link")).toHaveCount(1);
  await latest.click();
  await expect(dialog.getByRole("link").first()).toContainText(newer.title);
  await dialog.getByRole("button", { name: "Load more" }).click();
  await expect(original).toBeVisible();
  await dialog.getByRole("button", { name: "Try again" }).click();
  await expect(dialog.getByRole("link")).toHaveCount(3);
  await expect(dialog.getByRole("link").last()).toContainText(older.title);
  revision = 2;
  await dialog.getByRole("button", { name: "Refresh tasks" }).click();
  await expect(dialog.getByRole("link")).toHaveCount(0);
  await expect(dialog.getByText("Couldn’t load tasks")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.locator("#workbench-sidebar").getByRole("button", { name: "Tasks", exact: true })).toBeFocused();
});

test("a long goal leaves the result within reach and can be read without losing the selected step", async ({ page, isMobile }, info) => {
  const thread = await createThread(page, "Review agenda");
  const goal = "Summarize the milestones. " + "Group the weekly notes by date and check any gaps. ".repeat(14) + "Finish with open questions.";
  const id = await startTask(page, thread, goal, [{title: "Summarize milestones"}]);
  await waitForStatus(page, id, "completed");
  await page.goto(`/studio?thread=${thread}&task=${id}`);
  const canvas = page.locator(`.task-canvas[data-task-id="${id}"]`);
  const result = canvas.getByRole("tab", { name: "Result", exact: true });
  await expect(result).toHaveAttribute("aria-selected", "true");
  const heading = canvas.locator("h2.task-goal");
  await expect(heading).toHaveText(goal);
  const reply = canvas.locator("[data-step-reply]").first();
  await expect(reply).toBeInViewport();
  if (isMobile) {
    const tabs = page.locator(".canvas-tabs");
    expect(await tabs.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await expect(tabs.getByRole("tab", { name: "Context" })).toBeInViewport({ratio: .98});
  }
  await canvas.getByRole("button", { name: "Show full goal", exact: true }).click();
  await expect(heading).toHaveAttribute("data-expanded", "true");
  await heading.focus();
  await heading.press("End");
  await expect.poll(() => heading.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
  await canvas.getByRole("button", { name: "Show less", exact: true }).click();
  await expect(heading).toHaveAttribute("data-expanded", "false");
  expect(await heading.evaluate(el => el.scrollTop)).toBe(0);
  await expect(result).toHaveAttribute("aria-selected", "true");
  await expect(reply).toBeInViewport();
  await capture(page, info, "long-goal");
});
