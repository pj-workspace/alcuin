import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { Thread } from "../../packages/contracts/src/index";

const threadsUrl = "http://localhost:8100/v1/threads";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function createThread(request: APIRequestContext, title: string): Promise<Thread> {
  const response = await request.post(threadsUrl, { headers, data: { agent_id: "agt_operations", title } });
  expect(response.ok()).toBe(true);
  return response.json();
}

test("rename another conversation while keeping the current draft, then find and reopen it", async ({ page, request, isMobile }) => {
  const key = randomUUID().slice(0, 8);
  const current = await createThread(request, (isMobile ? "当前会话 " : "Current conversation ") + key);
  const target = await createThread(request, (isMobile ? "初稿 " : "First draft ") + key);
  const revised = (isMobile ? "已确认的交班安排 " : "Confirmed handover plan ") + key;
  const draft = isMobile ? "明早还需要确认交班时间。" : "Confirm the handover time tomorrow.";
  const runs: string[] = [];
  const patches: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && /^\/v1\/threads\/[^/]+\/runs$/.test(path)) runs.push(path);
    if (req.method() === "PATCH" && path.endsWith("/title")) patches.push(path);
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=" + current.id);
  const composer = page.getByRole("textbox", { name: isMobile ? "消息输入" : "Message input", exact: true });
  await composer.fill(draft);
  const toggle = page.locator("header").getByRole("button", { name: isMobile ? "切换侧栏" : "Toggle sidebar" });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const row = page.locator("#workbench-sidebar").locator(`[data-thread-id="${target.id}"]`);
  const rename = row.getByRole("button", { name: isMobile ? "重命名会话" : "Rename conversation", exact: true });
  const title = row.getByRole("textbox", { name: isMobile ? "会话标题" : "Conversation title", exact: true });
  const editTitles = page.getByRole("button", { name: "编辑会话标题", exact: true });
  const finishTitles = page.getByRole("button", { name: "完成编辑标题", exact: true });
  async function startMobileEdit() {
    await editTitles.tap();
    await expect(finishTitles).toBeVisible();
    await row.locator(".thread-row").tap();
  }
  if (isMobile) {
    await expect(rename).toBeHidden();
    await startMobileEdit();
  } else await row.locator(".thread-row").press("F2");
  await expect(title).toHaveValue(target.title);
  if (isMobile) {
    const drawer = await page.locator("#workbench-sidebar").boundingBox();
    const editor = await title.boundingBox();
    const save = await row.getByRole("button", { name: "保存标题" }).boundingBox();
    expect(page.viewportSize()!.width - drawer!.width).toBeGreaterThanOrEqual(44);
    expect(editor!.width).toBeGreaterThanOrEqual(drawer!.width / 2);
    expect(Math.min(Math.round(save!.height), Math.round(save!.width))).toBeGreaterThanOrEqual(44);
  }
  await title.fill(revised);
  if (isMobile) await row.getByRole("button", { name: "取消", exact: true }).tap();
  else await title.press("Escape");
  await expect(row.locator(".thread-title")).toHaveText(target.title);
  if (isMobile) {
    await expect(editTitles).toBeVisible();
    await startMobileEdit();
    await title.fill("放弃这次修改");
    await finishTitles.tap();
    await expect(editTitles).toBeVisible();
    await expect(title).toBeHidden();
    await expect(row.locator(".thread-title")).toHaveText(target.title);
  } else await expect(row.locator(".thread-row")).toBeFocused();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === current.id);
  await expect(composer).toHaveValue(draft);
  expect(patches).toEqual([]);

  if (isMobile) await startMobileEdit();
  else {
    await row.hover();
    await rename.click();
  }
  await title.fill(revised);
  const saved = page.waitForResponse(r => r.request().method() === "PATCH" && r.url() === threadsUrl + "/" + target.id + "/title");
  if (isMobile) await row.getByRole("button", { name: "保存标题", exact: true }).tap();
  else await title.press("Enter");
  expect((await saved).ok()).toBe(true);
  await expect(row.locator(".thread-title")).toHaveText(revised);
  if (isMobile) await expect(editTitles).toBeVisible();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === current.id);
  await expect(composer).toHaveValue(draft);

  await page.reload();
  await expect(composer).toHaveValue(draft);
  if (isMobile && await toggle.getAttribute("aria-expanded") === "true") await toggle.click();
  if (isMobile) await page.getByRole("button", { name: "搜索或跳转" }).tap();
  else await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: isMobile ? "搜索工作区" : "Search workspace" });
  await dialog.getByRole("combobox").fill(revised);
  await dialog.getByRole("option").filter({ hasText: revised }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === target.id);
  await expect(page.locator(".conversation-header h1")).toHaveText(revised);
  const detail = await request.get(threadsUrl + "/" + target.id, { headers });
  expect(detail.ok()).toBe(true);
  expect((await detail.json()).thread.title).toBe(revised);
  expect(patches).toEqual([`/v1/threads/${target.id}/title`]);
  expect(runs).toEqual([]);
});

test("browse and search a pending historical conversation by its display title without starting work", async ({ page, request, isMobile }) => {
  const id = "thr_legacy_" + randomUUID();
  const displayTitle = isMobile ? "核对周末值班交接" : "Review the weekend handover";
  const phrase = isMobile ? "夜班负责人" : "night shift lead";
  const calls: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (path === `/v1/threads/${id}/title/ensure` ||
      (req.method() === "POST" && /^\/v1\/threads\/[^/]+\/runs$/.test(path))) calls.push(path);
  });
  const bootstrap = await request.get("http://localhost:8100/v1/bootstrap", { headers });
  expect(bootstrap.ok()).toBe(true);
  const data = await bootstrap.json();
  const agent = data.agents[0];
  const legacy = {
    id, workspace_id: data.workspace.id, agent_id: agent.id, agent_version_id: agent.current_version_id,
    title: "Working session", title_status: "pending", display_title: displayTitle,
    context: {}, created_at: "2026-09-12T00:00:00Z",
  };
  await page.route("**/v1/bootstrap", route => route.fulfill({ json: { ...data, threads: [legacy, ...data.threads] } }));
  await page.route("**/v1/search/messages", route => route.fulfill({ json: route.request().postDataJSON().query === phrase
    ? [{ thread_id: id, thread_title: legacy.title, run_id: "fixture-run", role: "user", created_at: legacy.created_at,
      start: 0, end: phrase.length, excerpt: phrase }] : [] }));
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=new");
  const toggle = page.locator(".topbar").getByRole("button", { name: isMobile ? "切换侧栏" : "Toggle sidebar" });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(page.locator(`[data-thread-id="${id}"] .thread-title`)).toHaveText(displayTitle);
  if (isMobile) {
    await toggle.tap();
    await page.getByRole("button", { name: "搜索或跳转" }).tap();
  } else {
    await page.keyboard.press("Control+k");
  }
  const dialog = page.getByRole("dialog", { name: isMobile ? "搜索工作区" : "Search workspace" });
  await dialog.getByRole("combobox").fill(displayTitle);
  await expect(dialog.getByRole("option").filter({ hasText: displayTitle })).toBeVisible();
  await dialog.getByRole("combobox").fill(phrase);
  await expect(dialog.getByRole("option").filter({ hasText: phrase })).toContainText(displayTitle);
  if (isMobile) await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  else await dialog.getByRole("combobox").press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === "new");
  expect(calls).toEqual([]);
});

test("a conflicting rename keeps both titles visible until the user saves again", async ({ page, request, isMobile }) => {
  const thread = await createThread(request, "Initial handover " + randomUUID().slice(0, 8));
  const remote = "Evening handover";
  const draft = "Morning handover";
  const url = threadsUrl + "/" + thread.id;
  async function storedTitle() {
    const detail = await request.get(url, { headers });
    expect(detail.ok()).toBe(true);
    return (await detail.json()).thread.title;
  }
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=" + thread.id);
  await expect(page.locator(".conversation-header h1")).toHaveText(thread.title);
  const toggle = page.locator(".topbar").getByRole("button", { name: "Toggle sidebar" });
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  const row = page.locator("#workbench-sidebar").locator(`[data-thread-id="${thread.id}"]`);
  if (isMobile) {
    await page.getByRole("button", { name: "Edit conversation titles" }).tap();
    await row.locator(".thread-row").tap();
  } else {
    await row.hover();
    await row.getByRole("button", { name: "Rename conversation" }).click();
  }
  const input = row.getByRole("textbox", { name: "Conversation title" });
  await expect(input).toHaveValue(thread.title);
  await input.fill(draft);
  const changed = await request.patch(url + "/title", { headers, data: { expected_title: thread.title, title: remote } });
  expect(changed.ok()).toBe(true);

  const save = row.getByRole("button", { name: "Save title" });
  const nextPatch = () => page.waitForResponse(response =>
    response.request().method() === "PATCH" && response.url() === url + "/title");
  const conflict = nextPatch();
  await save.click();
  expect((await conflict).status()).toBe(409);
  await expect(row.getByRole("alert")).toContainText(remote);
  await expect(input).toHaveValue(draft);
  expect(await storedTitle()).toBe(remote);

  const confirmed = nextPatch();
  await save.click();
  expect((await confirmed).ok()).toBe(true);
  await expect(row.locator(".thread-title")).toHaveText(draft);
  await expect(page.locator(".conversation-header h1")).toHaveText(draft);
  expect(await storedTitle()).toBe(draft);
});

test("a sent excerpt keeps its original title and opens the renamed source at the quoted passage", async ({ page, request }) => {
  test.setTimeout(90_000);
  const source = await createThread(request, "Initial incident notes");
  const destination = await createThread(request, "Shift briefing");
  const excerpt = "Keep the evening shift on call.";
  const context = "Checkout is recovering. ";
  async function send(thread: Thread, data: { input: string; message_references?: object[] }) {
    const response = await request.post(threadsUrl + "/" + thread.id + "/runs", { headers, data });
    expect(response.status()).toBe(202);
    const { id } = await response.json() as { id: string };
    await expect.poll(async () => {
      const detail = await request.get("http://localhost:8100/v1/runs/" + id, { headers });
      expect(detail.ok()).toBe(true);
      return (await detail.json()).status;
    }, { timeout: 30_000 }).toBe("completed");
    return id;
  }
  const sourceRun = await send(source, { input: context + excerpt + " Review again at nine." });
  const start = context.length;
  const end = start + excerpt.length;
  const sentRun = await send(destination, {
    input: "What follow-up is required?",
    message_references: [{ thread_id: source.id, run_id: sourceRun, role: "user", start, end }],
  });
  const newTitle = "Confirmed incident notes";
  const renamed = await request.patch(threadsUrl + "/" + source.id + "/title", {
    headers, data: { expected_title: source.title, title: newTitle },
  });
  expect(renamed.ok()).toBe(true);

  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=" + destination.id);
  const stored = page.locator(`.conversation-turn[data-run-id="${sentRun}"] .user-message details`);
  await expect(stored.locator("summary strong")).toHaveText(source.title);
  await stored.locator("summary").click();
  await expect(stored.locator("blockquote")).toHaveText(excerpt);
  await stored.getByRole("link", { name: "Open original message" }).click();
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === source.id &&
    url.searchParams.get("run") === sourceRun && url.searchParams.get("speaker") === "user" &&
    url.searchParams.get("start") === String(start) && url.searchParams.get("end") === String(end));
  await expect(page.locator(".conversation-header h1")).toHaveText(newTitle);
  const original = page.locator(`.conversation-turn[data-run-id="${sourceRun}"] .user-turn`);
  await expect(original).toBeFocused();
  await expect.poll(() => original.evaluate(element => {
    const matches: string[] = [];
    CSS.highlights.get("alcuin-message-match")?.forEach(range => {
      if (range instanceof Range && element.contains(range.commonAncestorContainer)) matches.push(range.toString());
    });
    return matches;
  })).toEqual([excerpt]);
});
