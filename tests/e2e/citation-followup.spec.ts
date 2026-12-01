import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Route } from "@playwright/test";
import type { ExecutionEvent, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
const title = "发布前核对手册";
const policy = "根据《Release Readiness Policy》，发布前须指定回滚负责人，验证监控告警，并保存审批记录。";
const question = "结合网页介绍和发布手册，哪些能力由平台提供，哪些事项需要发布负责人确认？";

async function createThread(request: APIRequestContext, content = policy) {
  async function post(path: string, data?: unknown) {
    const res = await request.post(api + path, { headers, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  }
  const source = await post("/knowledge/sources", { name: "发布手册 " + randomUUID() });
  const doc = await post(`/knowledge/sources/${source.id}/documents`, {
    title, content, metadata: { page_number: 1 },
  });
  expect(doc.indexed).toBe(true);
  const catalog = await request.get(api + "/extensions", { headers });
  expect(catalog.ok()).toBe(true);
  const tools = ["web.search", "knowledge.search"];
  const extensions = (await catalog.json() as Array<{
    manifest_id: string; manifest: { contributions: { tools?: { name: string }[] } };
  }>).filter(ext => ext.manifest.contributions.tools?.some(t => tools.includes(t.name))).map(ext => ext.manifest_id);
  const agent = await post("/agents", {
    slug: "source-review-" + randomUUID(), definition: {
      identity: { name: "发布资料助手" }, instructions: "Answer using the supplied source evidence.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
      tools, extensions, knowledge: [source.id],
    },
  });
  await post(`/agents/${agent.id}/publish`);
  const thread = await post("/threads", { agent_id: agent.id, title: "发布准备与平台能力" });
  return { thread, sourceId: source.id as string, documentId: doc.document.id as string };
}

async function runEvents(request: APIRequestContext, runId: string) {
  async function read() {
    const response = await request.get(`${api}/runs/${runId}`, { headers });
    expect(response.ok()).toBe(true);
    return response.json() as Promise<Run & { events: ExecutionEvent[] }>;
  }
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  return (await read()).events;
}

test("compares two recorded sources in a follow-up and reopens their original evidence", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const { thread } = await createThread(request);
  const runsUrl = `${api}/threads/${thread.id}/runs`;
  const submitted: Record<string, unknown>[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url() === runsUrl) submitted.push(req.postDataJSON());
  });
  await page.addInitScript((locale) => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", locale === "zh" ? "light" : "dark");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async () => { sessionStorage.setItem("unexpected-clipboard", "true"); },
      readText: async () => { sessionStorage.setItem("unexpected-clipboard", "true"); return ""; },
    } });
  }, zh ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  await expect(page.locator(".sidebar-footer")).toHaveAttribute("data-state", "connected");
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const send = page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true });
  async function submit(text: string) {
    await draft.fill(text);
    const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
    await send.click();
    const response = await receipt;
    expect(response.status()).toBe(202);
    const run = await response.json() as Run;
    const events = await runEvents(request, run.id);
    await expect(send).toBeVisible();
    return { run, events };
  }
  const turns = page.locator(".conversation-turn");
  const originals: ExecutionEvent[] = [];
  const prompts = [
    ["请联网查找 Alcuin 平台能提供哪些能力。", "web.search"],
    ["请检索知识库，核对发布前需要完成哪些检查。", "knowledge.search"],
  ] as const;
  for (const [prompt, tool] of prompts) {
    const { events } = await submit(prompt);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool.completed", payload: expect.objectContaining({ tool, status: "succeeded" }) }),
    ]));
    const event = events.find(e => e.type === "citation.created");
    expect(event?.payload.snippet).toBeTruthy();
    originals.push(event!);
  }
  async function expandSource(turn: Locator) {
    const history = turn.getByRole("button", { name: zh ? "查看引用来源" : "View cited sources", exact: true });
    if (await history.isVisible()) await history.click();
    const list = turn.locator("button.citation-sources-toggle").filter({ hasText: zh ? "来源与证据" : "Sources & evidence" }).first();
    await expect(list).toBeVisible();
    if (await list.getAttribute("aria-expanded") !== "true") await list.click();
    const row = turn.locator(".citation-source-row").first();
    if (await row.getAttribute("aria-expanded") !== "true") await row.click();
    return turn.getByRole("button", { name: zh ? "加入提问" : "Add to question", exact: true }).first();
  }
  await draft.fill(question);
  for (let i = 0; i < originals.length; i++) {
    const turn = turns.nth(i);
    await (await expandSource(turn)).click();
    await expect(draft).toBeFocused();
    await expect(turn.getByRole("button", { name: zh ? "已加入提问" : "Added to question", exact: true })).toBeDisabled();
  }
  await expect(draft).toHaveValue(question);
  expect(submitted).toHaveLength(2);
  const reviewLabel = zh ? "查看提问来源" : "Review question sources";
  const tray = page.getByRole("button", { name: reviewLabel, exact: true });
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  const items = review.locator(".citation-draft-item");
  await expect(tray).toContainText("2");
  // Fail only the first restoration call. Retry and all content reads use the real API.
  await page.route("**/citation-preview", route => route.abort("failed"), { times: 1 });
  await page.reload();
  await expect(page.locator(".composer .send-button")).toBeDisabled();
  await tray.click();
  const retry = items.getByRole("button", { name: zh ? "重新加载引用" : "Retry source" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(items.locator("blockquote")).toHaveCount(2);
  await items.nth(1).getByRole("button", { name: zh ? /^移除/ : /^Remove / }).click();
  await expect(items).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tray).toBeFocused();
  await (await expandSource(turns.nth(1))).click();
  await expect(tray).toContainText("2");
  await expect(draft).toHaveValue(question);
  await expect(draft).toBeFocused();
  expect(submitted).toHaveLength(2);
  if (zh) expect((await tray.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath("selected-sources-draft.png"), scale: "css" });
  await tray.click();
  for (const [i, source] of originals.entries()) {
    await expect(items.nth(i).locator("blockquote")).toHaveText(source.payload.snippet);
  }
  await expect(review).not.toContainText("knowledge://");
  await review.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
  const boxes = await items.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  if (zh) {
    expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].bottom);
  } else {
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right);
  }
  await page.screenshot({ path: info.outputPath("selected-sources-review.png"), scale: "css" });
  if (zh) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(review).toHaveCSS("animation-name", "none");
  }
  await review.getByRole("button", { name: zh ? "返回提问" : "Back to question", exact: true }).click();
  await expect(draft).toBeFocused();
  await page.route(runsUrl, route => route.fulfill({ status: 503, json: { detail: "Temporary interruption" } }), { times: 1 });
  await send.click();
  await expect(page.getByText("Temporary interruption", { exact: true }).first()).toBeVisible();
  await expect(draft).toHaveValue(question);
  await expect(tray).toContainText("2");
  const finalInput = question + " 请逐项说明。";
  const { run, events } = await submit(finalInput);
  const pointers = originals.map(e => ({ run_id: e.run_id, event_id: e.id }));
  expect(submitted).toHaveLength(4);
  expect(submitted[3].input).toBe(finalInput);
  expect(submitted[3].citation_references).toEqual(pointers);
  expect(JSON.stringify(submitted[3])).not.toContain(policy);
  expect(events.filter(e => e.type.startsWith("tool."))).toEqual([]);
  const reused = events.filter(e => e.type === "citation.created");
  expect(reused).toHaveLength(2);
  expect(new Set(reused.map(e => e.payload.citation_id)).size).toBe(2);
  const answer = turns.last().locator(".agent-turn");
  for (const [i, original] of originals.entries()) {
    expect(reused[i].payload).toMatchObject({
      source_run_id: original.run_id, source_event_id: original.id, retrieved_at: original.timestamp,
      locator: original.payload.locator, snippet: original.payload.snippet,
    });
    await expect(answer.locator(".markdown-content p").filter({ has: page.locator(".citation-inline") }).nth(i)).toContainText(original.payload.snippet);
  }
  const response = await request.get(`${api}/threads/${thread.id}`, { headers });
  expect(response.ok()).toBe(true);
  const detail = await response.json() as { messages: ThreadMessage[] };
  const user = detail.messages.find(m => m.run_id === run.id && m.role === "user");
  expect(user?.parts.filter(p => p.type === "citation_reference")).toMatchObject(originals.map((e, i) => ({
    ...pointers[i], snippet: e.payload.snippet, locator: e.payload.locator, retrieved_at: e.timestamp,
  })));
  await page.reload();
  const saved = turns.last().locator(".user-message .citation-snapshot");
  await expect(saved).toHaveCount(2);
  for (const [i, source] of originals.entries()) {
    await saved.nth(i).locator("summary").click();
    await expect(saved.nth(i).locator("blockquote")).toHaveText(source.payload.snippet);
    await saved.nth(i).locator("summary").click();
    await answer.locator(".citation-inline").nth(i).click();
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview.locator("blockquote")).toHaveText(source.payload.snippet);
    await expect(preview.locator("time")).toHaveAttribute("datetime", source.timestamp);
    await expect(preview.locator("time")).toContainText(zh ? "沿用之前的来源" : "From an earlier answer");
    if (i === 1) {
      await preview.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
      await preview.screenshot({ path: info.outputPath("reused-source-preview.png"), scale: "css" });
    }
    await preview.getByRole("button", { name: zh ? "关闭证据" : "Close evidence" }).click();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  const unsent = "请保留这段尚未发送的核对意见。";
  await draft.fill(unsent);
  const originLabel = zh ? "查看首次检索" : "View original retrieval";
  const originDialog = page.getByRole("dialog", { name: zh ? "首次检索" : "Original retrieval", exact: true });
  const back = page.getByRole("button", { name: zh ? "返回刚才的位置" : "Back to previous position", exact: true });
  const target = page.locator('.conversation-turn[data-source-current="true"]');
  for (const [entry, i] of [["snapshot", 0], ["inline", 1]] as const) {
    const source = originals[i];
    const marker = answer.locator(".citation-inline").nth(i);
    const snapshot = saved.nth(i);
    const trigger = entry === "snapshot" ? snapshot.locator("summary") : marker;
    const surface = entry === "snapshot"
      ? snapshot
      : page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await trigger.click();
    const launch = surface.getByRole("button", { name: originLabel, exact: true });
    const travel = originDialog.getByRole("button", { name: zh ? "在对话中查看" : "Show in conversation", exact: true });
    const retryOrigin = originDialog.getByRole("button", { name: zh ? "重试" : "Retry", exact: true });
    const originUrl = `${api}/threads/${thread.id}/citation-origin`;
    if (entry === "snapshot") {
      let capture!: (route: Route) => void;
      const pending = new Promise<Route>(resolve => { capture = resolve; });
      await page.route(originUrl, route => capture(route), { times: 1 });
      await launch.click();
      const route = await pending;
      await expect(originDialog.getByRole("status")).toBeVisible();
      await expect(travel).toHaveCount(0);
      await route.fulfill({ status: 503, json: { detail: "Temporary interruption" } });
      await expect(originDialog.getByRole("alert")).toBeVisible();
      await expect(travel).toHaveCount(0);
      await retryOrigin.click();
    } else {
      await launch.click();
    }
    await expect(originDialog).toBeVisible();
    expect(await originDialog.evaluate(el => el.matches("dialog:modal"))).toBe(true);
    await expect(originDialog).toContainText(prompts[i][0]);
    await expect(originDialog.locator("time")).toHaveAttribute("datetime", source.timestamp);
    await expect(originDialog.locator("blockquote")).toHaveText(source.payload.snippet);
    if (entry === "inline") {
      await page.screenshot({ path: info.outputPath("original-retrieval-dialog.png"), scale: "css" });
    }
    const returnAnchor = entry === "snapshot" ? launch : marker;
    const departureY = await returnAnchor.evaluate(el => el.getBoundingClientRect().top);
    await travel.click();
    await expect(originDialog).toBeHidden();
    await expect(target).toHaveCount(1);
    await expect(target.locator(".user-message")).toContainText(prompts[i][0]);
    await expect(target).toBeFocused();
    await expect(target.locator(".user-message")).toBeInViewport();
    await expect(back).toHaveCount(1);
    await expect(back).toBeInViewport();
    if (entry === "inline") {
      await page.screenshot({ path: info.outputPath("original-retrieval-conversation.png"), scale: "css" });
    }
    if (entry === "inline") {
      await page.keyboard.press("Tab");
      await expect.poll(() => target.evaluate(el => document.activeElement !== el && el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
    } else await back.click();
    await expect(back).toHaveCount(0);
    await expect(target).toHaveCount(0);
    await expect(returnAnchor).toBeFocused();
    await expect(returnAnchor).toBeInViewport();
    await expect.poll(() => returnAnchor.evaluate((el, y) => Math.abs(el.getBoundingClientRect().top - y), departureY)).toBeLessThan(8);
    if (!(await launch.isVisible())) await trigger.click();
    if (entry === "snapshot") {
      await page.route(originUrl, route => route.fulfill({ status: 422, json: { detail: {
        code: "citation_reference_unavailable",
        message: "This source has no usable recorded excerpt in this conversation.",
      } } }), { times: 1 });
      await launch.click();
      await expect(originDialog.getByRole("status")).toContainText(zh ? "无法查看首次检索记录" : "The original retrieval is unavailable");
      await expect(retryOrigin).toHaveCount(0);
      await expect(travel).toHaveCount(0);
    } else {
      await launch.click();
      await expect(originDialog).toContainText(prompts[i][0]);
    }
    await page.keyboard.press("Escape");
    await expect(originDialog).toBeHidden();
    await expect(launch).toBeFocused();
    if (entry !== "snapshot") {
      await surface.getByRole("button", { name: zh ? "关闭证据" : "Close evidence" }).click();
    }
    await expect(draft).toHaveValue(unsent);
  }
  expect(submitted).toHaveLength(4);
  expect(await page.evaluate(() => sessionStorage.getItem("unexpected-clipboard"))).toBeNull();
});
