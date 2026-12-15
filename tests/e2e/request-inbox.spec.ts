import { expect, test, type Locator } from "@playwright/test";
import type { PendingRequestItem } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";

test("find an unsent answer beyond the sidebar, preview it and return to a different draft", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const headers = { "x-alcuin-workspace": `ws_request_inbox_${info.project.name}` };
  const runs: string[] = [];
  async function createThread(title: string) {
    const result = await request.post(api + "/threads", { headers, data: { title } });
    expect(result.ok()).toBe(true);
    return (await result.json()).id as string;
  }
  async function prepare(title: string, kind: PendingRequestItem["kind"]) {
    const thread = await createThread(title);
    const input = kind === "question"
      ? label("Ask my audience before preparing a report.", "先问我报告给谁看，再准备报告。")
      : label("Update this incident to monitoring.", "更新工单为观察中。");
    const result = await request.post(`${api}/threads/${thread}/runs`, { headers, data: { input } });
    expect(result.ok()).toBe(true);
    const run = (await result.json()).id as string;
    runs.push(run);
    let item: PendingRequestItem | undefined;
    await expect.poll(async () => {
      const index = await request.get(api + "/pending-requests?limit=50", { headers });
      expect(index.ok()).toBe(true);
      const items: PendingRequestItem[] = (await index.json()).items;
      item = items.find(entry => entry.run_id === run && entry.kind === kind);
      return item?.request_id;
    }, { timeout: 15_000 }).toBeTruthy();
    return item!;
  }
  async function capture(dialog: Locator, name: string) {
    await expect.poll(() => dialog.evaluate(el =>
      el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.screenshot({ path: info.outputPath(name), scale: "css", animations: "disabled" });
  }

  try {
    const incident = label("Incident review", "事件复核");
    const weekly = label("Weekly summary", "每周小结");
    const target = label("Friday briefing", "周五简报");
    await prepare(incident, "approval");
    await prepare(weekly, "question");
    await prepare(label("Service recovery", "服务恢复"), "approval");
    await prepare(label("Team newsletter", "团队月刊"), "question");
    const boundary = await prepare(label("On-call follow-up", "值班跟进"), "approval");
    const question = await prepare(target, "question");
    const origin = await createThread(label("Shift handover", "交接安排"));

    const writes: string[] = [];
    const queries: URLSearchParams[] = [];
    const searchTerm = label("Friday", "周五");
    const leaked: string[] = [];
    await page.route(api + "/**", route => {
      const req = route.request();
      const url = new URL(req.url());
      const scoped = { ...req.headers(), ...headers };
      if (decodeURIComponent(req.url()).includes(searchTerm) || req.postData()?.includes(searchTerm)) leaked.push(url.pathname);
      if (req.method() === "POST" && /\/(inputs|approvals)\/|\/(commands|runs|tasks|threads|cancel)$/.test(url.pathname)) {
        writes.push(url.pathname);
      }
      if (url.pathname === "/v1/pending-requests" && url.searchParams.get("limit") === "50") {
        queries.push(new URLSearchParams(url.search));
        if (queries.length === 1) return route.fulfill({ status: 503 });
        // Force a short first page from the real API to exercise the cursor without 51 runs.
        if (queries.length === 2) url.searchParams.set("limit", "5");
      }
      return route.continue({ headers: scoped, url: url.href });
    });
    await page.addInitScript(mobile => {
      localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
      localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
    }, isMobile);
    await page.goto("/studio?thread=" + question.thread_id);
    const card = page.locator(`.agent-question[data-question-id="${question.request_id}"]`);
    const editor = card.getByRole("textbox");
    const answer = label("Night shift leads only", "仅夜班各组负责人");
    await card.getByRole("button", { name: label("Add details", "补充说明") }).click();
    await editor.fill(answer);

    const sidebar = page.locator("#workbench-sidebar");
    async function openSidebar() {
      const toggle = page.locator("header").getByRole("button", { name: /Toggle sidebar|切换侧栏/ });
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      await expect(sidebar).toBeVisible();
    }
    await openSidebar();
    await sidebar.locator(`[data-thread-id="${origin}"] .thread-row`).click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
    const composer = page.getByRole("textbox", { name: label("Message input", "消息输入"), exact: true });
    const draft = label("Prepare tomorrow’s handover", "准备明天的交接");
    await composer.fill(draft);
    await openSidebar();
    const group = sidebar.getByRole("button", { name: /Waiting for you|等你回应/ });
    if (await group.getAttribute("aria-expanded") === "false") await group.click();
    await expect(sidebar.locator(`a[href*="question=${question.request_id}"]`)).toHaveCount(0);
    expect(queries).toHaveLength(0);
    await sidebar.getByRole("button", { name: /View all|查看全部/ }).click();

    const list = page.getByRole("dialog", { name: label("All requests", "全部待办") });
    const row = list.getByRole("button", { name: target });
    const action = list.getByRole("button", { name: incident });
    const other = list.getByRole("button", { name: weekly });
    const retry = list.getByRole("button", { name: /Retry|重试/ });
    await expect(retry).toBeVisible();
    await expect(action).toBeVisible();
    await expect(row).toHaveCount(0);
    await retry.click();
    await expect(row).toBeVisible();
    expect(queries.map(params => Object.fromEntries(params))).toEqual([
      { limit: "50" }, { limit: "50" },
      { limit: "50", after_at: boundary.requested_at, after_id: boundary.request_id },
    ]);
    await expect(list).not.toContainText(answer);
    await capture(list, "inbox.png");

    await list.getByRole("button", { name: /^Actions|^确认/ }).click();
    await expect(action).toBeVisible();
    await expect(row).toHaveCount(0);
    await list.getByRole("button", { name: /^(All|全部)(?:\s|\d|$)/ }).click();
    await expect(action).toBeVisible();
    await expect(row).toBeVisible();
    await list.getByRole("button", { name: /^Questions|^问题/ }).click();
    await expect(action).toHaveCount(0);
    await expect(other).toBeVisible();
    const search = list.getByRole("searchbox");
    await search.fill(searchTerm);
    await expect(other).toHaveCount(0);
    await expect(row).toBeVisible();
    await search.clear();
    await expect(other).toBeVisible();
    await list.getByRole("button", { name: /^Drafts|^草稿/ }).click();
    await expect(other).toHaveCount(0);
    await search.fill(searchTerm);
    await expect(row).toBeVisible();
    expect(queries).toHaveLength(3);
    await row.click();

    const preview = page.getByRole("dialog", { name: label("Request preview", "待办预览") });
    const resume = preview.getByRole("link", { name: label("Resume answer", "继续回答") });
    await expect(resume).toBeInViewport();
    await expect(preview).not.toContainText(answer);
    await expect(preview).not.toContainText(draft);
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
    await capture(preview, "inbox-preview.png");
    await preview.getByRole("button", { name: /Back to list|返回列表/ }).click();
    await expect(row).toBeFocused();
    await expect(search).toHaveValue(searchTerm);
    await search.clear();
    await expect(other).toHaveCount(0);
    await search.fill(searchTerm);
    await row.click();
    await resume.click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === question.thread_id
      && url.searchParams.get("run") === question.run_id && url.searchParams.get("question") === question.request_id);
    await expect(editor).toBeFocused();
    await expect(editor).toBeInViewport();
    await expect(editor).toHaveValue(answer);
    const trip = page.locator("[data-request-trip]:visible");
    await trip.getByRole("button", { name: label("Back to list", "返回列表") }).click();
    await expect(row).toBeFocused();
    await expect(search).toHaveValue(searchTerm);
    await expect(list.getByRole("button", { name: /^Drafts|^草稿/ })).toHaveAttribute("aria-pressed", "true");
    expect(await page.evaluate(() => sessionStorage.getItem("alcuin:request-return:v1"))).not.toContain(searchTerm);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(editor).toHaveValue(answer);
    await page.locator("[data-return-to-chat]:visible").click();
    await expect(page).toHaveURL(url => url.searchParams.get("thread") === origin);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(draft);
    expect(writes).toEqual([]);
    expect(leaked).toEqual([]);
    const snapshot = await request.get(`${api}/runs/${question.run_id}`, { headers });
    expect(snapshot.ok()).toBe(true);
    expect((await snapshot.json()).status).toBe("waiting_for_input");
  } finally {
    const results = await Promise.all(runs.map(run => request.post(`${api}/runs/${run}/cancel`, { headers })));
    for (const result of results) expect(result.ok()).toBe(true);
  }
});
