import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { Run, Thread } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function seedConversation(request: APIRequestContext, title: string, input: string) {
  const created = await request.post(`${api}/threads`, {
    headers, data: { agent_id: "agt_operations", title, context: {} },
  });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  return { thread, run: await addTurn(request, thread, input) };
}

async function addTurn(request: APIRequestContext, thread: Thread, input: string) {
  const accepted = await request.post(`${api}/threads/${thread.id}/runs`, { headers, data: { input } });
  expect(accepted.status()).toBe(202);
  const run: Run = await accepted.json();
  await expect.poll(async () => {
    const response = await request.get(`${api}/runs/${run.id}`, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json() as Run).status;
  }, { timeout: 25_000 }).toBe("completed");
  return run;
}

async function expectLanding(page: Page, thread: Thread, run: Run, role: "user" | "assistant", text: string, query: string, afterReload = false) {
  await expect(page).toHaveURL((url) => url.pathname === "/studio" &&
    url.searchParams.get("thread") === thread.id && url.searchParams.get("run") === run.id &&
    url.searchParams.get("speaker") === role && [...url.searchParams.keys()].sort().join(",") === "run,speaker,thread" &&
    !decodeURIComponent(url.href).toLowerCase().includes(query.toLowerCase()));
  const message = page.locator(`.conversation-turn[data-run-id="${run.id}"] .${role === "user" ? "user" : "agent"}-turn`);
  await expect(message).toBeFocused();
  await expect.poll(() => message.evaluate((element) => {
    const highlight = CSS.highlights.get("alcuin-message-match");
    const matches: string[] = [];
    highlight?.forEach((range) => {
      if (range instanceof Range && element.contains(range.commonAncestorContainer)) matches.push(range.toString());
    });
    return matches;
  })).toEqual(afterReload ? [] : [query]);
  await expect(message).toContainText(text);
  await expect(message).toBeInViewport();
}

test("search persisted messages, dismiss into a draft and revisit either speaker", async ({ page, request }, testInfo) => {
  test.setTimeout(90_000);
  const token = randomUUID().slice(0, 8);
  const mobile = testInfo.project.name === "mobile";
  const phrase = mobile ? "交班安排" : "handover notes";
  const dayTitle = mobile ? "早班交接" : "Morning shift";
  const nightTitle = mobile ? "晚班值守" : "Evening shift";
  const dayInput = mobile ? "请整理明天的交班安排，列出早班接手后要确认的三件事。" :
    "Please prepare the handover notes for tomorrow’s morning shift.";
  const nightInput = mobile ? "今晚的交班安排有调整，请把值班人员和需要跟进的事项列出来。" :
    "Please list tonight’s staffing changes in the handover notes.";
  const day = await seedConversation(request, dayTitle, dayInput);
  const reply = "Checkout latency is recovering";
  await page.addInitScript((mobile) => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    if (mobile) localStorage.setItem("alcuin-theme", "dark");
  }, mobile);
  if (mobile) await page.emulateMedia({ reducedMotion: "reduce" });
  const bootstrap = page.waitForResponse(response => new URL(response.url()).pathname === "/v1/bootstrap" && response.ok());
  await page.goto("/studio?thread=new");
  const initialData = await (await bootstrap).json() as { threads: Thread[] };
  if (mobile) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const composer = page.getByRole("textbox", { name: mobile ? "消息输入" : "Message input", exact: true });
  const draft = mobile ? "明天早班还需要确认值班名单。" : "Draft for the next shift";
  await composer.fill(draft);
  // Another tab adds this conversation after the Studio sidebar has loaded.
  const night = await seedConversation(request, nightTitle, nightInput);
  expect(initialData.threads.some(thread => thread.id === night.thread.id)).toBe(false);
  // The chosen turn is now several replies above Studio's normal landing position.
  for (const followup of (mobile
    ? ["请列出待确认事项。", "哪些事项需要明早处理？", "帮我整理成简短清单。", "把清单分为两组。"]
    : ["List the open questions.", "Which items can wait until tomorrow?", "Prepare a concise checklist.", "Split that list into two groups."])) {
    await addTurn(request, night.thread, followup);
  }
  const launcher = page.getByRole("button", { name: mobile ? "搜索或跳转" : /Search or jump to/i });
  const dialog = page.getByRole("dialog", { name: mobile ? "搜索工作区" : "Search workspace", exact: true });
  const query = dialog.getByRole("combobox", { name: mobile ? "搜索工作区" : "Search workspace", exact: true });
  const open = async () => {
    if (mobile) await launcher.tap();
    else await page.keyboard.press("Control+k");
    await expect(query).toBeFocused();
  };
  const capture = async (name: string) => {
    const path = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path, scale: "css" });
    await testInfo.attach(`${testInfo.project.name}-${name}`, { path, contentType: "image/png" });
  };
  await open();
  await query.fill(`missing-${token}`);
  await expect(dialog.getByRole("status")).toHaveText(mobile ? "没有找到匹配结果。" : "No matching results.");
  if (mobile) await dialog.getByRole("button", { name: "关闭", exact: true }).tap();
  else await query.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/thread=new$/);
  await expect(composer).toHaveValue(draft);
  await open();
  await query.fill(phrase);
  const userResult = dialog.getByRole("option").filter({ hasText: night.thread.title }).filter({ hasText: nightInput }).first();
  await expect(dialog.getByRole("option").filter({ hasText: day.thread.title }).filter({ hasText: dayInput }).first()).toBeVisible();
  await expect(userResult).toBeVisible();
  await capture("user-search-results");
  if (mobile) await userResult.tap();
  else {
    await query.press("ArrowDown");
    await query.press("ArrowUp");
    await expect(userResult).toHaveAttribute("aria-selected", "true");
    await query.press("Enter");
  }
  await expectLanding(page, night.thread, night.run, "user", nightInput, phrase);
  await capture("user-landing");
  await page.reload();
  await expectLanding(page, night.thread, night.run, "user", nightInput, phrase, true);

  for (let visit = 0; visit < 2; visit += 1) {
    await open();
    await query.fill(reply);
    const result = dialog.getByRole("option").filter({ hasText: day.thread.title }).filter({ hasText: reply }).first();
    await expect(result).toBeVisible();
    if (visit === 0) await capture("search-results");
    if (mobile) await result.tap();
    else await result.click();
    await expectLanding(page, day.thread, day.run, "assistant", reply, reply);
    if (visit === 0) await capture("assistant-landing");
  }
});

test("late searches cannot replace newer results and a failed search can be retried", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "mobile", "The real search journey covers touch interaction.");
  let finishOlder!: () => void;
  const held = new Promise<void>((resolve) => { finishOlder = resolve; });
  let oldDelivered = false;
  let attempts = 0;
  await page.route("**/v1/search/messages", async (route) => {
    const req = route.request();
    expect(req.method()).toBe("POST");
    const { query } = req.postDataJSON() as { query: string };
    if (query === "earlier lookup") await held;
    if (query === "retry lookup" && ++attempts === 1) {
      await route.fulfill({ status: 503, json: { detail: "Temporary failure" } });
      return;
    }
    const hit = { thread_id: "thr_lookup", thread_title: "Lookup test", run_id: "run_lookup", role: "user", excerpt: query };
    await route.fulfill({ json: [hit] }).catch((error: unknown) => {
      // Browsers may discard the older response when the query changes.
      if (query !== "earlier lookup") throw error;
    });
    if (query === "earlier lookup") oldDelivered = true;
  });
  await page.goto("/studio?thread=new");
  await page.getByRole("button", { name: /Search or jump to/i }).click();
  const dialog = page.getByRole("dialog", { name: "Search workspace" });
  const box = dialog.getByRole("combobox");
  try {
    const requested = page.waitForRequest((req) => req.url().endsWith("/v1/search/messages") && req.method() === "POST");
    await box.fill("earlier lookup");
    await requested;
    await box.fill("newer lookup");
    const latest = dialog.getByRole("option").filter({ hasText: "newer lookup" });
    await expect(latest).toBeVisible();
    finishOlder();
    await expect.poll(() => oldDelivered).toBe(true);
    await expect(latest).toBeVisible();
    await expect(dialog.getByRole("option").filter({ hasText: "earlier lookup" })).toHaveCount(0);

    await box.fill("retry lookup");
    await expect(dialog.getByRole("status")).toContainText("Message search is unavailable.");
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(dialog.getByRole("option").filter({ hasText: "retry lookup" })).toBeVisible();
    await expect(box).toHaveValue("retry lookup");
    expect(attempts).toBe(2);
  } finally {
    finishOlder();
    await page.unrouteAll({ behavior: "wait" });
  }
});
