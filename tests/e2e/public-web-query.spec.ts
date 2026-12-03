import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { ExecutionEvent, Run } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
const sourceTitle = "City Archives visiting hours";
const passage = "The City Archives reading room opens at 10 am on Saturdays.";
const sourceUrl = "https://archive.example.org/visiting-hours";

function composer(page: Page, mobile: boolean) {
  const label = (en: string, zh: string) => mobile ? zh : en;
  const button = (en: string, zh: string) => page.getByRole("button", { name: label(en, zh), exact: true });
  return {
    input: page.getByRole("textbox", { name: label("Message input", "消息输入") }),
    summary: page.getByRole("group", { name: label("Public web query", "公开网页搜索词"), exact: true }),
    async start() {
      await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), mobile ? "zh" : "en");
      await page.goto("/studio?thread=new");
    },
    async editQuery() {
      await button("Add content and tools", "添加内容与工具").click();
      await button("Search the web", "查网页").click();
      return page.getByRole("textbox", { name: label("Web search keywords", "网页搜索关键词") });
    },
    apply: page.getByRole("group", { name: label("Search the web", "查网页"), exact: true })
      .getByRole("button", { name: label("Apply", "应用"), exact: true }),
    async send(request: APIRequestContext) {
      const send = button("Send message", "发送消息");
      await expect(send).toBeEnabled();
      const receipt = page.waitForResponse(r => r.request().method() === "POST" && /\/threads\/[^/]+\/runs$/.test(r.url()));
      await send.click();
      const response = await receipt;
      expect(response.status()).toBe(202);
      const run: Run = await response.json();
      const read = async () => {
        const detail = await request.get(api + "/runs/" + run.id, { headers });
        expect(detail.ok()).toBe(true);
        return detail.json() as Promise<Run & { events: ExecutionEvent[] }>;
      };
      await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
      return { body: response.request().postDataJSON(), events: (await read()).events,
        turn: page.locator(`.conversation-turn[data-run-id="${run.id}"]`) };
    },
  };
}

async function capture(page: Page, path: string) {
  await page.evaluate(async () => {
    const entries = document.getAnimations().filter(animation =>
      animation.playState === "running" && Number.isFinite(animation.effect?.getComputedTiming().endTime),
    );
    await Promise.allSettled(entries.map(animation => animation.finished));
  });
  await page.screenshot({ path, scale: "css", animations: "disabled" });
}

async function searches(request: APIRequestContext, caseId: string) {
  const response = await request.get("http://127.0.0.1:9412/_test/web-lookups/" + caseId);
  expect(response.ok()).toBe(true);
  return response.json();
}

test("a normal Studio turn searches only the explicit keywords and preserves its cited evidence", async ({ page, request, isMobile }, info) => {
  test.setTimeout(100_000);
  const c = composer(page, isMobile);
  const caseId = "CA-" + randomUUID().slice(0, 8).toUpperCase();
  const query = "City Archives Saturday hours, visitor bulletin " + caseId;
  const note = "Tell me when the reading room opens. My private reservation for " + caseId + " is P-442.";
  await c.start();
  await expect(c.input).toHaveValue("");
  await capture(page, info.outputPath("web-query-empty-composer.png"));
  await c.input.fill(note);
  const keywords = await c.editQuery();
  await expect(keywords).toHaveValue("");
  await keywords.fill(query);
  await c.apply.click();
  await expect(c.input).toHaveValue(note);
  await capture(page, info.outputPath("web-query-draft.png"));
  expect(await searches(request, caseId)).toEqual([]);

  const first = await c.send(request);
  expect(first.body).toMatchObject({ input: note, web_query: query });
  expect(await searches(request, caseId)).toEqual([query]);
  const requested = first.events.filter(e => e.type === "tool.requested" && e.payload.tool === "web.search");
  expect(requested.map(e => e.payload.arguments.query)).toEqual([query]);
  const calls = first.events.filter(e => e.type === "tool.completed" && e.payload.tool === "web.search");
  expect(calls).toHaveLength(1);
  expect(calls[0].payload).toMatchObject({ source: "user_web_query", outcome: "results" });
  expect(first.events.filter(e => e.type === "citation.created")).toHaveLength(1);
  await expect(first.turn.locator(".markdown-answer")).toContainText(passage);
  await expect(c.summary).toContainText(query);
  const count = isMobile ? "返回 1 条结果" : "1 result";
  await expect(c.summary).toContainText(count);
  await expect(page).toHaveURL(/thread=thr_/);
  await page.reload();
  await expect(c.summary).toContainText(query);
  await expect(c.summary).toContainText(count);
  await capture(page, info.outputPath("web-query-sent.png"));
  const marker = first.turn.locator(".citation-inline");
  if (isMobile) await marker.tap();
  else await marker.click();
  const evidence = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(evidence).toContainText(sourceTitle);
  await expect(evidence.locator("blockquote")).toHaveText(passage);
  await expect(evidence.getByRole("link")).toHaveAttribute("href", sourceUrl);
  await capture(page, info.outputPath("web-query-evidence.png"));
  const close = evidence.getByRole("button", { name: isMobile ? "关闭证据" : "Close evidence" });
  if (isMobile) await close.tap();
  else await close.click();
  await expect(evidence).toHaveCount(0);
  await c.input.fill("Thank you. Keep this note in our conversation.");
  await expect(c.input).toHaveValue("Thank you. Keep this note in our conversation.");
  const next = await c.send(request);
  expect(next.body.web_query).toBeUndefined();
  expect(next.events.filter(e => e.payload.tool === "web.search")).toEqual([]);
  expect(await searches(request, caseId)).toEqual([query]);
  await page.reload();
  await expect(next.turn).toBeVisible();
  await expect(c.summary).toHaveCount(1);
  await expect(c.summary).toContainText(query);
  await expect(c.summary).toContainText(count);
});

for (const [keyword, outcome] of [["unlisted", "empty"], ["outage", "unavailable"]] as const) {
  test("a requested search reports " + outcome + " without a fabricated source", async ({ page, request, isMobile }, info) => {
    test.setTimeout(75_000);
    const c = composer(page, isMobile);
    const caseId = "CA-" + randomUUID().slice(0, 8).toUpperCase();
    const query = "Archive hours " + keyword + " " + caseId;
    await c.start();
    await (await c.editQuery()).fill(query);
    await c.apply.click();
    const result = await c.send(request);
    expect(result.body).toMatchObject({ input: query, web_query: query });
    expect(await searches(request, caseId)).toEqual([query]);
    expect(result.events.filter(e => e.type === "tool.completed" && e.payload.tool === "web.search").map(e => e.payload.outcome)).toEqual([outcome]);
    expect(result.events.filter(e => e.type === "citation.created")).toEqual([]);
    await expect(result.turn.locator(".markdown-answer")).toContainText(
      outcome === "empty" ? "no matching source" : "search service was unavailable",
    );
    await expect(result.turn.locator(".citation-inline")).toHaveCount(0);
    await expect(c.summary).toContainText(query);
    const outcomeLabel = outcome === "empty"
      ? (isMobile ? "未找到结果" : "No results")
      : (isMobile ? "搜索服务暂时不可用" : "Search unavailable");
    await expect(c.summary).toContainText(outcomeLabel);
    await capture(page, info.outputPath("web-query-" + outcome + ".png"));
  });
}

test("a rejected public query keeps the unpublished message and keywords editable", async ({ page, request, isMobile }) => {
  const c = composer(page, isMobile);
  const caseId = "CA-" + randomUUID().slice(0, 8).toUpperCase();
  const privateNote = "Please check the reading room schedule.";
  const rejectedKeywords = "Archive " + caseId + " token=example-only";
  await c.start();
  await c.input.fill(privateNote);
  await (await c.editQuery()).fill(rejectedKeywords);
  await c.apply.click();
  const response = page.waitForResponse(r => r.request().method() === "POST" && /\/threads\/[^/]+\/runs$/.test(r.url()));
  await page.getByRole("button", { name: isMobile ? "发送消息" : "Send message", exact: true }).click();
  expect((await response).status()).toBe(422);
  await expect(c.input).toHaveValue(privateNote);
  await page.getByRole("button", { name: isMobile ? "编辑网页查询" : "Edit web query" }).click();
  const keywords = page.getByRole("textbox", { name: isMobile ? "网页搜索关键词" : "Web search keywords" });
  await expect(keywords).toHaveValue(rejectedKeywords);
  expect(await searches(request, caseId)).toEqual([]);
  const publicKeywords = "City Archives hours " + caseId;
  await keywords.fill(publicKeywords);
  await c.apply.click();
  const fixed = await c.send(request);
  expect(fixed.body).toMatchObject({ input: privateNote, web_query: publicKeywords });
  expect(await searches(request, caseId)).toEqual([publicKeywords]);
});
