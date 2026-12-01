import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { ArtifactResource, Task } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function createTaskDocuments(request: APIRequestContext, zh: boolean) {
  async function post(path: string, data: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const goal = zh ? "准备档案馆开放日资料" : "Prepare archive opening day documents";
  const steps = zh ? [
    { title: "准备来访须知", description: "请起草一份市档案馆来访须知。" },
    { title: "交接服务台", description: "请起草档案馆服务台交接说明。" },
  ] : [
    { title: "Prepare the visitor notice", description: "Draft a visitor notice for the City Archives." },
    { title: "Hand over the desk", description: "Draft an archive desk handover." },
  ];
  const agent = await post("/agents", {
    slug: "archive-editor-" + randomUUID(),
    definition: {
      identity: { name: "Archive editor" }, instructions: "Write the requested document for each step.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
    },
  });
  await post(`/agents/${agent.id}/publish`, {});
  const thread = await post("/threads", { title: goal, agent_id: agent.id });
  const task: Task = await post(`/threads/${thread.id}/tasks`, { goal, steps });
  await post(`/tasks/${task.id}/commands`, {
    command: "start", expected_revision: task.revision, idempotency_key: randomUUID(),
  });
  async function readTask(): Promise<Task> {
    const response = await request.get(api + "/tasks/" + task.id, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  await expect.poll(async () => (await readTask()).status, { timeout: 30_000 }).toBe("completed");
  const completed = await readTask();
  const documents = await Promise.all(completed.plan.steps.map(async step => {
    const evidence = step.evidence.filter(item => item.kind === "artifact");
    expect(evidence).toHaveLength(1);
    expect(evidence[0].resource_id).toBeTruthy();
    const response = await request.get(api + "/artifacts/" + evidence[0].resource_id, { headers });
    expect(response.ok()).toBe(true);
    const document: ArtifactResource = await response.json();
    expect(document).toMatchObject({ thread_id: thread.id, source_run_id: step.attempts[0].run_id, title: evidence[0].label });
    return document;
  }));
  expect(documents.map(doc => doc.title)).toEqual(zh ? ["市档案馆来访须知", "档案馆服务台交接说明"]
    : ["City Archives visitor notice", "Archive desk handover"]);
  expect(documents[0].id).not.toBe(documents[1].id);
  return { task: completed, documents };
}

test("reads, edits, and returns to each Task step's own document", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { task, documents: [notice, handover] } = await createTaskDocuments(request, zh);
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  await page.emulateMedia({ reducedMotion: zh ? "reduce" : "no-preference" });
  const canvas = page.locator(".task-canvas");
  const evidence = canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ });
  const result = page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true });
  const origin = (doc: ArtifactResource) => canvas.locator(`.task-artifact-open[data-artifact-id="${doc.id}"]`);
  const back = page.getByRole("button", { name: zh ? "返回任务" : "Back to task", exact: true });
  const body = page.locator(".artifact-document");
  const editor = page.locator(".artifact-content-field textarea");
  const edit = page.getByRole("button", { name: zh ? "编辑" : "Edit", exact: true });
  const save = page.getByRole("button", { name: zh ? "保存" : "Save", exact: true });
  async function enterEvidence() {
    await result.click();
    await evidence.click();
    await expect(canvas.locator('.task-evidence-item[data-kind="artifact"]')).toHaveCount(0);
    for (const [index, doc] of [notice, handover].entries()) {
      await expect(origin(doc)).toContainText(doc.title);
      await expect(canvas.locator(".task-evidence-group").filter({ hasText: task.plan.steps[index].title })
        .locator(`.task-artifact-open[data-artifact-id="${doc.id}"]`)).toBeVisible();
    }
  }
  async function returnTo(doc: ArtifactResource) {
    await back.click();
    await expect(evidence).toHaveAttribute("aria-selected", "true");
    await expect(origin(doc)).toBeFocused();
    await expect(origin(doc)).toBeInViewport();
  }
  async function capture(name: string) {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    await info.attach(name, { path, contentType: "image/png" });
  }
  await page.goto("/studio?thread=" + task.thread_id);
  await enterEvidence();
  await capture("task-artifact-steps");
  if (zh) await origin(notice).tap();
  else await origin(notice).press("Enter");
  await expect(body.getByRole("heading", { name: notice.title, exact: true })).toBeFocused();
  await expect(body).toContainText(notice.content);
  await expect(body).not.toContainText(handover.content);
  await capture("task-artifact-reading");
  await edit.click();
  const update = zh ? "来访者可在一楼服务台登记。" : "Visitors may register at the ground-floor desk.";
  const saved = notice.content + "\n\n" + update;
  await editor.fill(saved);
  await save.click();
  await expect(body).toContainText(update);
  const readNotice = async () => {
    const response = await request.get(api + "/artifacts/" + notice.id, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  };
  expect(await readNotice()).toMatchObject({ content: saved, version: notice.version + 1 });
  await returnTo(notice);
  await origin(handover).click();
  await expect(body).toContainText(handover.content);
  await returnTo(handover);
  const plan = canvas.getByRole("tab", { name: zh ? /计划/ : /Plan/ });
  await plan.click();
  for (const [index, doc] of [notice, handover].entries()) {
    const step = task.plan.steps[index];
    const stepRow = canvas.locator(".task-step-row").filter({ hasText: step.title });
    await stepRow.getByRole("button").click();
    const detail = canvas.locator(`.task-step-detail[data-task-step-id="${step.id}"]`);
    const trigger = detail.locator(`.task-artifact-open[data-artifact-id="${doc.id}"]`);
    await expect(detail.locator(".task-artifact-open")).toHaveCount(1);
    await trigger.click();
    await expect(body).toContainText(index === 0 ? update : handover.content);
    await back.click();
    await expect(plan).toHaveAttribute("aria-selected", "true");
    await expect(stepRow).toHaveClass(/selected/);
    await expect(detail.getByRole("heading", { name: step.title, exact: true })).toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeInViewport();
  }
  await page.reload();
  await enterEvidence();
  await origin(notice).click();
  await expect(body).toContainText(update);
  await edit.click();
  const draft = saved + "\n\n" + (zh ? "新的草稿段落。" : "New draft paragraph.");
  await editor.fill(draft);
  await page.locator("#canvas-tab-task").click();
  await evidence.click();
  await origin(handover).click();
  await expect(editor).toHaveValue(draft);
  await page.getByRole("button", { name: zh ? "保留草稿并退出" : "Keep draft and close", exact: true }).click();
  await returnTo(handover);
  await origin(handover).click();
  await expect(body).toContainText(handover.content);
  await returnTo(handover);
  await origin(notice).click();
  await page.getByRole("button", { name: zh ? "继续编辑" : "Resume editing", exact: true }).click();
  await expect(editor).toHaveValue(draft);
  expect(await readNotice()).toMatchObject({ content: saved, version: notice.version + 1 });
});

test("result document rows recover from a missing document and ignore an earlier late read", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { task, documents: [first, second] } = await createTaskDocuments(request, zh);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + task.thread_id);
  await page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true }).click();
  const result = page.locator(".task-result");
  const firstRow = result.locator(`.task-artifact-open[data-artifact-id="${first.id}"]`);
  const secondRow = result.locator(`.task-artifact-open[data-artifact-id="${second.id}"]`);
  const firstURL = api + "/artifacts/" + first.id;
  await page.route(firstURL, route => route.fulfill({ status: 404, json: { detail: "Artifact not found" } }), { times: 1 });
  const [failed] = await Promise.all([page.waitForResponse(firstURL), firstRow.click()]);
  expect(failed.status()).toBe(404);
  await expect(result).toBeVisible();
  await expect(page.getByText(zh ? "这份文档已不可用。" : "This document is unavailable.", { exact: true })).toBeVisible();
  await expect(firstRow).toHaveAttribute("aria-busy", "false");
  const foreign = { ...first, thread_id: "different_thread", content: "Unrelated document body" };
  await page.route(firstURL, route => route.fulfill({ json: foreign }), { times: 1 });
  await Promise.all([page.waitForResponse(firstURL), firstRow.click()]);
  await expect(firstRow).toHaveAttribute("aria-busy", "false");
  await expect(result).toBeVisible();
  await expect(page.getByText(foreign.content, { exact: true })).toHaveCount(0);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let finished!: () => void;
  const settled = new Promise<void>(resolve => { finished = resolve; });
  await page.route(firstURL, async route => {
    try {
      const response = await route.fetch();
      await gate;
      await route.fulfill({ response });
    } finally { finished(); }
  }, { times: 1 });
  const body = page.locator(".artifact-document");
  try {
    await firstRow.click();
    await expect(firstRow).toHaveAttribute("aria-busy", "true");
    await secondRow.click();
    await expect(body).toContainText(second.content);
  } finally { release(); }
  await settled;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(body).toContainText(second.content);
  await page.getByRole("button", { name: zh ? "返回任务" : "Back to task", exact: true }).click();
  await expect(secondRow).toBeFocused();
  await expect(secondRow).toBeInViewport();
  await firstRow.click();
  await expect(body).toContainText(first.content);
});
