import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { ExecutionEvent, Run, Thread, ThreadDetail } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const prompts = {
  en: [
    "Plan a Saturday visit to the City Archives. Meet at the south gate.",
    "Plan a Saturday visit to the City Archives. Meet at the north gate and deliver notes to the team lead.",
    "Plan a Saturday visit to the City Archives. Meet at the south gate and skip the backup reminder.",
  ],
  zh: [
    "请写一份市档案馆周六查阅指南，建议在南门集合。",
    "请写一份市档案馆周六查阅指南，建议在北门集合，结束后交给组长。",
    "请写一份市档案馆周六查阅指南，建议在南门集合，省略备份提醒。",
  ],
};

async function seed(request: APIRequestContext, zh: boolean, initial = 0, revision = 1) {
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBeTruthy();
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: zh ? "周六查阅指南" : "Saturday visit",
  } });
  expect(created.ok()).toBeTruthy();
  const thread: Thread = await created.json();
  const url = api + "/threads/" + thread.id;
  const prompt = zh ? prompts.zh : prompts.en;
  async function run(index: number, revises?: string) {
    const response = await request.post(url + "/runs", { headers, data: {
      input: prompt[index], web_query: "City Archives Saturday CA-" + randomUUID().slice(0, 8).toUpperCase(),
      revises_run_id: revises,
    } });
    expect(response.status()).toBe(202);
    const result: Run = await response.json();
    const read = async () => (await request.get(api + "/runs/" + result.id, { headers })).json() as Promise<Run & { events: ExecutionEvent[] }>;
    await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
    const source = (await read()).events.find(event => event.type === "citation.created");
    expect(source).toMatchObject({ run_id: result.id, payload: { label: "City Archives visiting hours" } });
    return source!;
  }
  const before = await run(initial);
  const after = await run(revision, before.run_id);
  const detail: ThreadDetail = await (await request.get(url, { headers })).json();
  const replies = [before, after].map(event => {
    const message = detail.messages.find(row => row.role === "assistant" && row.run_id === event.run_id);
    const text = message!.parts.map(part => part.type === "text" ? part.text : "").join("");
    expect(Array.from(text).length).toBeGreaterThan(1200);
    return text;
  });
  return { thread, url, before, after, replies };
}

async function openComparison(page: Page, thread: Thread, zh: boolean) {
  await page.addInitScript(zh => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    localStorage.setItem("alcuin-theme", zh ? "dark" : "light");
  }, zh);
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const draft = zh ? "最后一步改了什么？请引用原文。" : "What changed in the last step? Cite both replies.";
  await editor.fill(draft);
  const title = zh ? "对比回答" : "Compare replies";
  await button(page, title).click();
  const panel = page.getByRole("dialog", { name: title, exact: true });
  await expect(panel).toBeVisible();
  return { panel, editor, draft };
}

test.setTimeout(75_000);


test("review distant changes, adjust both excerpts and trace each quoted paragraph after sending", async ({ page, request, isMobile }) => {
  const zh = isMobile;
  const { thread, url, before, after, replies } = await seed(request, zh);
  const sent: string[] = [];
  page.on("request", r => { if (r.method() === "POST" && r.url() === url + "/runs") sent.push(r.url()); });
  const { panel, draft, editor } = await openComparison(page, thread, zh);
  const open = button(panel, zh ? "2 处变化" : "2 changes");
  await open.click();
  const group = panel.getByRole("group", { name: zh ? "逐处查看" : "Review changes" });
  const left = zh ? "联络员" : "coordinator";
  const right = zh ? "组长" : "team lead";
  const active = panel.locator("[data-current-change]");
  await expect(active).toHaveText([/南门|south gate/, /北门|north gate/]);
  const prev = button(group, zh ? "上一处变化" : "Previous change");
  const next = button(group, zh ? "下一处变化" : "Next change");
  const verifyBothInView = async () => {
    await expect.poll(() => active.evaluateAll(nodes => nodes.length === 2 && nodes.every(node => {
      const view = node.closest("[data-comparison-reading]")!.getBoundingClientRect();
      const target = node.getBoundingClientRect();
      return target.top >= view.top - 1 && target.bottom <= view.bottom + 1;
    }))).toBe(true);
  };
  await next.click();
  await expect(group.locator("del")).toHaveText(left);
  await expect(group.locator("ins")).toHaveText(right);
  await verifyBothInView();
  await expect(active).toContainText([left, right]);
  await prev.click();
  await expect(active).toHaveText([/南门|south gate/, /北门|north gate/]);
  await verifyBothInView();
  await next.click();
  await verifyBothInView();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const [i, event] of [before, after].entries()) {
    await group.locator(i ? "ins" : "del").click();
    const marker = active.nth(i).locator(".citation-inline");
    await expect(marker).toBeInViewport();
    await expect(marker).toHaveAttribute("data-citation-event", event.id);
    await marker.click();
    const preview = page.locator("dialog.citation-preview");
    await expect(preview).toContainText(event.payload.snippet);
    await preview.press("Escape");
    await expect(preview).toBeHidden();
    await expect(marker).toBeFocused();
  }
  await button(panel, zh ? "调整片段" : "Adjust passages").click();
  const field = page.getByRole("textbox", { name: zh ? "回复原文" : "Reply source" });
  const selection = () => field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd));
  await expect.poll(selection).toContain(left);
  expect(await selection()).not.toContain("[[cite:");
  await button(page, zh ? "下一步" : "Next").click();
  await expect.poll(selection).toContain(right);
  await button(page, zh ? "取消" : "Cancel").click();
  await expect(field).toBeHidden();
  await expect(active).toContainText([left, right]);
  const tray = page.locator("section[data-draft-key]");
  await expect(tray).toHaveCount(0);

  // A stale second passage must not leave the first passage in the draft.
  const previewUrl = api + "/search/messages/preview";
  await page.route(previewUrl, async route => {
    if (route.request().postDataJSON().run_id !== after.run_id) return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), excerpt: "wrong paragraph" } });
  });
  const quote = button(panel, zh ? "引用这两段" : "Quote both passages");
  await quote.click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(tray).toHaveCount(0);
  await expect(editor).toHaveValue(draft);
  await page.unroute(previewUrl);
  await quote.click();
  await expect(panel).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  const paragraphs = replies.map(text => text.split("\n\n").at(-1)!);
  const pointers = [before, after].map((event, i) => {
    const end = Array.from(replies[i]).length;
    return { thread_id: thread.id, run_id: event.run_id, role: "assistant", start: end - Array.from(paragraphs[i]).length, end };
  });
  await expect(tray.locator("blockquote")).toHaveText(paragraphs);
  await expect(tray.locator("summary mark")).toHaveText([left, right]);
  await page.reload();
  await expect(tray.locator("summary mark")).toHaveText([left, right]);
  expect(sent).toHaveLength(0);
  const posted = page.waitForResponse(r => r.request().method() === "POST" && r.url() === url + "/runs");
  await button(page, zh ? "发送消息" : "Send message").click();
  const response = await posted;
  expect(response.status()).toBe(202);
  const body = response.request().postDataJSON();
  expect(body.message_references).toEqual(pointers);
  expect(body.input).toBe(draft);
  expect(JSON.stringify(body)).not.toContain("[[cite:");
  const run = await response.json() as Run;
  const turn = page.locator('.conversation-turn[data-run-id="' + run.id + '"]');
  await expect(turn.locator(".user-turn summary mark")).toHaveText([left, right]);
  const markers = turn.locator(".agent-turn .citation-inline");
  await expect(markers).toHaveCount(2, { timeout: 20_000 });
  for (const [index, id] of [before.run_id, after.run_id].entries()) {
    await markers.nth(index).click();
    const evidence = page.locator("dialog.citation-preview");
    await expect(evidence.locator(".citation-excerpt")).toContainText([left, right][index]);
    const link = evidence.getByRole("link", { name: zh ? "查看原消息" : "Open original message" });
    expect(new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("run")).toBe(id);
    await evidence.press("Escape");
    await expect(evidence).toBeHidden();
  }
  expect(sent).toHaveLength(1);
});

for (const added of [false, true]) {
  test("quote only the actual " + (added ? "addition" : "removal") + " and never its neighbour", async ({ page, request, isMobile }) => {
    const zh = isMobile;
    const { thread, replies, before, after } = await seed(request, zh, added ? 2 : 0, added ? 0 : 2);
    const { panel, draft, editor } = await openComparison(page, thread, zh);
    await button(panel, zh ? "1 处变化" : "1 change").click();
    const text = replies[added ? 1 : 0];
    const reminder = text.split("\n\n").at(-2)!;
    await expect(panel.locator("[data-current-change]")).toHaveText(reminder);
    await expect(panel.locator("[data-current-change]")).toBeInViewport();
    const action = added ? (zh ? "引用新增段落" : "Quote addition") : (zh ? "引用删去的段落" : "Quote removal");
    const requestPreview = page.waitForRequest(req => req.method() === "POST" && req.url() === api + "/search/messages/preview");
    await button(panel, action).click();
    const start = Array.from(text.slice(0, text.lastIndexOf(reminder))).length;
    expect((await requestPreview).postDataJSON()).toEqual({
      thread_id: thread.id, role: "assistant", run_id: (added ? after : before).run_id, start, end: start + Array.from(reminder).length,
    });
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(draft);
    await expect(page.locator("section[data-draft-key] blockquote")).toHaveText([reminder]);
    await expect.poll(() => page.evaluate(() => CSS.highlights.has("alcuin-reply-current"))).toBe(false);
  });
}

test("switching changes cancels verification and quotes the new selection with exact Unicode offsets", async ({ page, request, isMobile }) => {
  const zh = isMobile;
  const { thread, replies, before, after } = await seed(request, zh);
  const { panel, editor, draft } = await openComparison(page, thread, zh);
  const open = button(panel, zh ? "2 处变化" : "2 changes");
  await open.press("Enter");
  const next = button(panel, zh ? "下一处变化" : "Next change");
  await next.press("Enter");
  const current = () => page.evaluate(() =>
    Array.from(CSS.highlights.get("alcuin-reply-current") ?? [], range => range.toString()));
  await expect.poll(current).toEqual(zh ? ["联络员", "组长"] : ["coordinator", "team lead"]);
  const quote = button(panel, zh ? "引用这两段" : "Quote both passages");
  const tray = page.locator("section[data-draft-key]");
  const url = api + "/search/messages/preview";
  const attempts: unknown[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let settled = false;
  await page.route(url, async route => {
    const pointer = route.request().postDataJSON();
    attempts.push(pointer);
    if (pointer.run_id !== after.run_id || pointer.start === 0) return route.continue();
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response }).catch(() => {});
    settled = true;
  });
  try {
    await quote.click();
    await expect.poll(() => attempts.length).toBe(2);
    await next.click();
    await expect.poll(current).toEqual(zh ? ["南", "北"] : ["south", "north"]);
  } finally {
    release();
  }
  await expect.poll(() => settled).toBe(true);
  await expect(tray).toHaveCount(0);
  await expect(panel).toBeVisible();
  const highlight = button(panel, zh ? "标出回复差异" : "Highlight differences");
  await highlight.click();
  await expect.poll(current).toEqual([]);
  await expect(open).toBeHidden();
  await expect(panel.locator("[data-current-change]")).toHaveCount(0);
  await highlight.click();
  await open.click();
  await quote.click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  const starts = replies.map(text => text.split("\n\n")[0]);
  await expect(tray.locator("blockquote")).toHaveText(starts);
  expect(attempts.slice(2)).toEqual(expect.arrayContaining([before, after].map((event, index) => ({
    thread_id: thread.id, run_id: event.run_id, role: "assistant", start: 0, end: Array.from(starts[index]).length,
  }))));
  expect(attempts).toHaveLength(4);
});

test("compare two independent corrections of a saved passage and read the original citation in place", async ({ page, request, isMobile: zh }) => {
  const label = (en: string, cn: string) => zh ? cn : en;
  const { thread, url, before, replies } = await seed(request, zh);
  const excerpt = label("south gate", "南门");
  const start = [...replies[0].slice(0, replies[0].indexOf(excerpt))].length;
  const pointer = { thread_id: thread.id, run_id: before.run_id, role: "assistant", start, end: start + [...excerpt].length };
  const saved = await request.post(api + "/saved-passages", { headers, data: pointer });
  expect(saved.ok()).toBeTruthy();
  const runs: string[] = [];
  const questions = zh ? prompts.zh : prompts.en;
  for (const input of questions.slice(1)) {
    const accepted = await request.post(url + "/runs", { headers, data: { input, corrects_reply: { ...pointer, excerpt } } });
    expect(accepted.status()).toBe(202);
    const result: Run = await accepted.json();
    runs.push(result.id);
    await expect.poll(async () => (await (await request.get(api + "/runs/" + result.id, { headers })).json()).status,
      { timeout: 25_000 }).toBe("completed");
  }
  const reads: string[] = [];
  page.on("request", req => {
    if (req.method() === "GET" && req.url().startsWith(url)) reads.push(req.url().slice(url.length));
  });
  await page.addInitScript(mobile => localStorage.setItem("alcuin-locale", mobile ? "zh" : "en"), zh);
  await page.goto("/studio?thread=new");
  await button(page, label("Add content and tools", "添加内容与工具")).click();
  await button(page, label("Quote saved passages", "引用收藏")).click();
  await page.getByRole("option").filter({ hasText: thread.title }).first().click();
  await button(page, label("Add to draft", "加入草稿")).click();
  const notice = button(page, label("Correction available", "这段有更正"));
  await expect(notice).toBeVisible();
  expect(reads.filter(path => !path || path.endsWith("/reply"))).toEqual([]);
  await notice.click();
  const history = page.getByRole("dialog", { name: label("Correction history", "更正记录") });
  await expect(history.locator("[data-correction-result]")).toHaveAttribute("data-correction-result", runs[1]);
  expect(reads).not.toContain("/runs/" + runs[0] + "/reply");
  await button(history, label("Previous correction", "上一次更正")).click();
  await expect(history.locator("[data-correction-result]")).toHaveAttribute("data-correction-result", runs[0]);
  await expect(history).toContainText(questions[1]);
  const compare = label("Compare replies", "对比回答");
  await button(history, compare).click();
  const panel = page.getByRole("dialog", { name: compare });
  if (zh) await panel.getByRole("tab", { name: "原回答" }).click();
  const citation = panel.getByRole("region", { name: label("Original reply", "原回答") }).locator(".citation-inline");
  await expect(citation).toHaveAttribute("data-citation-event", before.id);
  await citation.click();
  const preview = page.locator("dialog.citation-preview");
  await expect(preview).toContainText(before.payload.snippet);
  await preview.press("Escape");
  await expect(preview).toBeHidden();
  await page.keyboard.press("Escape");
  await button(history, label("Next correction", "下一次更正")).click();
  await expect(history.locator("[data-correction-result]")).toHaveAttribute("data-correction-result", runs[1]);
  await page.keyboard.press("Escape");
  await expect(notice).toBeFocused();
  await expect(page).toHaveURL(/thread=new/);
  expect(reads).not.toContain("");
});
