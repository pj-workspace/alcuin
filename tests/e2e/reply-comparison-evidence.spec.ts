import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { ExecutionEvent, Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function seedComparison(request: APIRequestContext, label: (en: string, zh: string) => string) {
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBe(true);
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: label("Compare web sources", "对比网页来源"),
  } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  expect(thread.workspace_id).toBe("ws_demo");
  const runsUrl = api + "/threads/" + thread.id + "/runs";

  async function seed(input: string, query: string, title: string, revises?: string) {
    const accepted = await request.post(runsUrl, { headers, data: {
      input, web_query: query, revises_run_id: revises,
    } });
    expect(accepted.status()).toBe(202);
    const run: Run = await accepted.json();
    expect(run).toMatchObject({ workspace_id: thread.workspace_id, thread_id: thread.id });
    const read = async () => {
      const result = await request.get(api + "/runs/" + run.id, { headers });
      expect(result.ok()).toBe(true);
      return result.json() as Promise<Run & { events: ExecutionEvent[] }>;
    };
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
    const citations = (await read()).events.filter(event => event.type === "citation.created");
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ run_id: run.id, payload: { label: title } });
    return citations[0];
  }
  const query = "City Archives Saturday CA-" + randomUUID().slice(0, 8).toUpperCase();
  const original = await seed(label("When does the archive open?", "档案馆几点开放？"), query, "City Archives visiting hours");
  const revised = await seed(label("What does Alcuin offer?", "Alcuin 有哪些功能？"), "Alcuin agent platform", "Alcuin agent platform", original.run_id);
  expect(revised.id).not.toBe(original.id);
  expect(revised.run_id).not.toBe(original.run_id);

  return { thread, runsUrl, original, revised };
}

test("keeps source 1 scoped to its reply when adding evidence from a comparison", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const { thread, runsUrl, original, revised } = await seedComparison(request, label);
  const posts: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) posts.push(req.url());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const draft = label("Quote the original bulletin.", "请摘录原公告。");
  await editor.fill(draft);
  const name = label("Compare replies", "对比回答");
  const turn = page.locator(`.conversation-turn[data-run-id="${revised.run_id}"]`);
  await activate(turn.getByRole("button", { name, exact: true }));
  const comparison = page.getByRole("dialog", { name, exact: true });
  const evidence = page.getByRole("dialog").and(page.locator(".citation-preview"));
  async function inspect(panel: string, source: ExecutionEvent) {
    const marker = comparison.getByRole("region", { name: panel, exact: true }).locator(".citation-inline").first();
    await expect(marker.locator(".citation-reference-number")).toHaveText("1");
    await expect(marker).toHaveAttribute("data-citation-event", source.id);
    await activate(marker);
    await expect(evidence).toContainText(source.payload.label);
    await expect(evidence.locator(".citation-excerpt")).toHaveText(source.payload.snippet);
  }
  await inspect(label("New reply", "新回答"), revised);
  await page.keyboard.press("Escape");
  await expect(evidence).toBeHidden();
  await expect(comparison).toBeVisible();
  const originalName = label("Original reply", "原回答");
  if (isMobile) await activate(comparison.getByRole("tab", { name: originalName }));
  await inspect(originalName, original);
  await page.screenshot({ path: info.outputPath("original-evidence.png"), animations: "disabled", scale: "css" });
  await activate(evidence.getByRole("button", { name: label("Add to question", "加入提问") }));
  await expect(comparison).toBeHidden();
  await expect(evidence).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  const review = page.getByRole("button", { name: label("Review question sources", "查看提问来源") });
  await expect(review).toContainText(original.payload.label);
  await expect(review).not.toContainText(revised.payload.label);
  await page.screenshot({ path: info.outputPath("draft-with-source.png"), animations: "disabled", scale: "css" });
  expect(posts).toEqual([]);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(posts).toEqual([runsUrl]);
  expect(await accepted.request().headerValue("X-Alcuin-Workspace")).toBe(thread.workspace_id);
  expect(accepted.request().postDataJSON()).toMatchObject({
    input: draft, citation_references: [{ run_id: original.run_id, event_id: original.id }],
  });
});

async function comparisonExcerpts(request: APIRequestContext, label: (en: string, zh: string) => string) {
  const { thread, runsUrl, original, revised } = await seedComparison(request, label);
  const messages = async () => {
    const response = await request.get(api + "/threads/" + thread.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).messages as ThreadMessage[];
  };
  const before = await messages();
  const originals = [original, revised].map(({ run_id }) => {
    const answer = before.find(m => m.run_id === run_id && m.role === "assistant")!;
    const excerpt = answer.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
    expect(excerpt).toContain("[[cite:s1]]");
    return { thread_id: thread.id, run_id, role: "assistant", start: 0, end: [...excerpt].length, excerpt };
  });
  const pointers = originals.map(({ thread_id, run_id, role, start, end }) => ({ thread_id, run_id, role, start, end }));
  return { thread, runsUrl, original, revised, messages, originals, pointers };
}

test("quotes two replies atomically, then gives each its own traceable source after reload", async ({ page, request, isMobile }, info) => {
  test.setTimeout(100_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const { thread, runsUrl, original, revised, messages, originals, pointers } = await comparisonExcerpts(request, label);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  const posts: string[] = [];
  page.on("request", req => { if (req.method() === "POST" && req.url() === runsUrl) posts.push(req.url()); });
  await page.goto("/studio?thread=" + thread.id);
  const draft = label("What differs between these replies?", "两条回答各自的依据是什么？");
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const tray = page.locator("section[data-draft-key]");
  const name = label("Compare replies", "对比回答");
  const open = page.getByRole("button", { name, exact: true });
  const comparison = page.getByRole("dialog", { name, exact: true });
  const both = comparison.getByRole("button", { name: label("Quote both replies", "引用两条回答") });
  const preview = api + "/search/messages/preview";
  await editor.fill(draft);
  await open.click();
  const seen = new Set<string>();
  await page.route(preview, async route => {
    const response = await route.fetch();
    const part = await response.json();
    seen.add(part.run_id);
    await route.fulfill({ response, json: part.run_id === revised.run_id ? { ...part, excerpt: "other" } : part });
  });
  await both.click();
  await expect(comparison.getByRole("alert")).toBeVisible();
  await expect.poll(() => seen.size).toBe(2);
  await expect(tray).toHaveCount(0);
  await page.unroute(preview);

  // Close after one preview has returned. Even a successful late response
  // for the other reply must leave the user's original draft alone.
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const ready = new Set<string>();
  await page.route(preview, async route => {
    const response = await route.fetch();
    const { run_id } = await response.json();
    if (run_id === revised.run_id) {
      ready.add(run_id);
      await pending;
    }
    await route.fulfill({ response });
    ready.add(run_id);
  });
  await both.click();
  try {
    await expect.poll(() => ready.size).toBe(2);
    await page.keyboard.press("Escape");
    await expect(comparison).toBeHidden();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(tray).toHaveCount(0);
  await expect(editor).toHaveValue(draft);
  expect(posts).toHaveLength(0);
  await open.click();
  await both.click();
  await expect(comparison).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await expect(tray.locator("details")).toHaveCount(2);
  await page.reload();
  const summaries = tray.locator("summary");
  await expect(summaries.first()).toContainText(label("Original reply", "原回答"));
  await expect(summaries.last()).toContainText(label("New reply", "新回答"));
  await expect(tray.locator("summary").filter({ hasText: "[[cite:" })).toHaveCount(0);
  await expect(editor).toHaveValue(draft);
  await page.screenshot({ path: info.outputPath("two-reply-draft.png"), scale: "css", animations: "disabled" });
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const cited = label("Cited in this passage", "这段话的来源");
  const context = api + "/search/messages/context";
  const origin = page.locator("dialog.citation-origin-dialog");
  const first = tray.locator("details").first();
  // Opening a collapsed quote is the first time its original citations are needed.
  let reads = 0;
  await page.route(context, route => ++reads === 1 ? route.fulfill({ status: 503 }) : route.continue());
  await activate(summaries.first());
  const retry = first.getByRole("button", { name: label("Retry", "重试") });
  await expect(retry).toBeVisible();
  expect(reads).toBe(1);
  await activate(retry);
  const group = first.getByRole("group", { name: cited });
  await expect(group).toContainText(original.payload.label);
  expect(reads).toBe(2);
  await page.unroute(context);
  await activate(group.getByRole("button"));
  await expect(origin).toContainText(original.payload.snippet);
  await page.keyboard.press("Escape");
  await expect(origin).toBeHidden();
  await expect(group.getByRole("button")).toBeFocused();
  await activate(summaries.first());
  await expect(editor).toHaveValue(draft);
  expect(posts).toHaveLength(0);
  const receipt = page.waitForResponse(r => r.request().method() === "POST" && r.url() === runsUrl);
  await page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }).click();
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON().message_references).toEqual(pointers);
  const run = await accepted.json();
  const turn = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const markers = turn.locator(".agent-turn .citation-inline");
  await expect(markers).toHaveCount(2, { timeout: 25_000 });
  const sent = (await messages()).find(m => m.run_id === run.id && m.role === "user")!;
  expect(sent.parts.filter(part => part.type === "message_reference")).toMatchObject(originals);
  const records = [original, revised];
  const continuation = label("Check this against the bulletin.", "请对照原公告核实。");
  await editor.fill(continuation);
  for (const [index, quote] of originals.entries()) {
    const marker = markers.nth(index);
    await expect(marker).toHaveText(String(index + 1));
    await activate(marker);
    const evidence = page.locator("dialog.citation-preview");
    const source = records[index]!;
    const quoted = evidence.getByRole("group", { name: cited });
    await expect(quoted).toContainText(source.payload.label);
    await expect(quoted).not.toContainText(records[1 - index]!.payload.label);
    const passage = evidence.locator(".citation-excerpt");
    await expect(passage).toContainText(quote.excerpt.replace("[[cite:s1]]", "1"));
    await expect(passage).not.toContainText("[[cite:");
    const link = evidence.getByRole("link", { name: label("Open original message", "查看原消息") });
    expect(new URL((await link.getAttribute("href"))!, page.url()).searchParams.get("run")).toBe(quote.run_id);
    const inline = passage.getByRole("button").first();
    await expect(inline).toHaveText("1");
    await activate(inline);
    await expect(origin).toContainText(source.payload.snippet);
    await expect(origin.getByRole("link", { name: label("Open original", "打开原文") }))
      .toHaveAttribute("href", source.payload.locator);
    if (index === 1) {
      await activate(origin.getByRole("button", { name: label("Add to question", "加入提问") }));
      await expect(origin).toBeHidden();
      await expect(evidence).toBeHidden();
      break;
    }
    await activate(origin.getByRole("button", { name: label("Go back", "返回原处") }));
    await expect(inline).toBeFocused();
    await expect(evidence).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(evidence).toBeHidden();
  }
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(continuation);
  await expect(page.getByRole("button", { name: label("Review question sources", "查看提问来源") }))
    .toContainText(revised.payload.label);
  expect(posts).toEqual([runsUrl]);
  const followup = page.waitForRequest(r => r.method() === "POST" && r.url() === runsUrl);
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  expect((await followup).postDataJSON()).toMatchObject({
    input: continuation, citation_references: [{ run_id: revised.run_id, event_id: revised.id }],
  });
});

test("reuses verified excerpts from a citation preview and source list without carrying over a previous source", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (control: Locator) => isMobile ? control.tap() : control.click();
  const { thread, runsUrl, messages, originals, pointers } = await comparisonExcerpts(request, label);
  const comparison = await request.post(runsUrl, { headers, data: {
    input: label("What differs between these replies?", "两条回答各自的依据是什么？"), message_references: pointers,
  } });
  expect(comparison.status()).toBe(202);
  const run: Run = await comparison.json();
  await expect.poll(async () => {
    const response = await request.get(api + "/runs/" + run.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).status;
  }, { timeout: 30_000 }).toBe("completed");

  const posts: string[] = [];
  page.on("request", req => { if (req.method() === "POST" && req.url() === runsUrl) posts.push(req.url()); });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + thread.id);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const draft = label("Which details should I verify?", "哪些细节还需核实？");
  await editor.fill(draft);
  const answer = page.locator(`.conversation-turn[data-run-id="${run.id}"] .agent-turn`);
  const evidence = page.locator("dialog.citation-preview");
  const ask = (container: Locator) => container.getByRole("button", { name: label("Ask about this excerpt", "就这段追问"), exact: true });
  const tray = page.locator("section[data-draft-key] details");
  const preview = api + "/search/messages/preview";
  await activate(answer.locator(".citation-inline").first());
  await expect(ask(evidence)).toBeVisible();
  await expect(evidence.locator(".citation-preview-passage")).toHaveCount(0);
  await expect(evidence.getByRole("group", { name: label("Cited in this passage", "这段话的来源") })).toBeVisible();
  await ask(evidence).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("excerpt-preview.png"), scale: "css", animations: "disabled" });

  // Let the first verification succeed only after the reader has moved to source 2.
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let checked: unknown;
  let checks = 0;
  await page.route(preview, async route => {
    const attempt = ++checks;
    if (attempt > 2) return route.continue();
    const response = await route.fetch();
    const part = await response.json();
    if (attempt === 2) return route.fulfill({ response, json: { ...part, excerpt: "!".repeat(part.end - part.start) } });
    checked = part;
    await pending;
    await route.fulfill({ response });
  });
  try {
    await activate(ask(evidence));
    await expect.poll(() => checked).toMatchObject(originals[0]!);
    await expect(evidence.getByRole("heading")).toHaveText(label("Original reply", "原回答"));
    await activate(evidence.getByRole("button", { name: label("Next source", "下一个来源"), exact: true }));
    await expect(evidence.getByRole("heading")).toHaveText(label("New reply", "新回答"));
    await expect(evidence.locator(".citation-excerpt")).toContainText(originals[1]!.excerpt.replace("[[cite:s1]]", "1"));
  } finally {
    release();
  }

  // A matching pointer with different text must also leave the draft untouched.
  await activate(ask(evidence));
  await expect.poll(() => checks).toBe(2);
  await expect(evidence.getByRole("alert")).toBeVisible();
  await expect(tray).toHaveCount(0);
  await expect(editor).toHaveValue(draft);
  const retry = page.waitForRequest(req => req.url() === preview && req.method() === "POST");
  await activate(ask(evidence));
  expect((await retry).postDataJSON()).toEqual(pointers[1]);
  await expect(evidence).toBeHidden();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await expect(tray).toHaveCount(1);

  const list = answer.locator(".citation-sources");
  const toggle = list.locator(".citation-sources-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await activate(toggle);
  const rows = list.locator(".citation-source-row");
  await activate(rows.nth(1));
  const added = list.getByRole("button", { name: label("Added to question", "已加入提问"), exact: true });
  await expect(added).toBeVisible();
  await expect(ask(list)).toHaveCount(0);
  await activate(added);
  await expect(editor).toBeFocused();
  await expect(tray).toHaveCount(1);
  expect(checks).toBe(3);
  await activate(rows.first());
  await expect(list.getByRole("group", { name: label("Cited in this passage", "这段话的来源") })).toBeVisible();
  await expect(ask(list)).toBeInViewport({ ratio: .98 });
  await page.screenshot({ path: info.outputPath("ask-about-excerpt.png"), scale: "css", animations: "disabled" });
  const verify = page.waitForRequest(req => req.url() === preview && req.method() === "POST");
  await activate(ask(list));
  expect((await verify).postDataJSON()).toEqual(pointers[0]);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(draft);
  await expect(tray).toHaveCount(2);
  expect(posts).toEqual([]);

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(posts).toEqual([runsUrl]);
  const body = accepted.request().postDataJSON();
  expect(body.input).toBe(draft);
  expect(body.message_references).toEqual([pointers[1], pointers[0]]);
  const sent: Run = await accepted.json();
  const saved = (await messages()).find(message => message.run_id === sent.id && message.role === "user")!;
  expect(saved.parts.filter(part => part.type === "message_reference")).toMatchObject([originals[1], originals[0]]);
});

test("one stalled excerpt can be retried without losing the other reply or the draft", async ({ page, request, isMobile }) => {
  test.setTimeout(75_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const { thread, original, runsUrl } = await comparisonExcerpts(request, label);
  const posted: string[] = [];
  page.on("request", req => { if (req.method() === "POST" && req.url() === runsUrl) posted.push(req.url()); });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  const draft = label("Which one should I use?", "我该采用哪一条？");
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const tray = page.locator("section[data-draft-key]");
  await editor.fill(draft);
  await page.getByRole("button", { name: label("Compare replies", "对比回答"), exact: true }).click();
  await page.getByRole("button", { name: label("Quote both replies", "引用两条回答"), exact: true }).click();
  await expect(tray.locator("summary")).toHaveCount(2);
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let delayed = false;
  await page.route(api + "/search/messages/preview", async route => {
    if (delayed || route.request().postDataJSON().run_id !== original.run_id) return route.continue();
    delayed = true;
    await gate;
    await route.abort().catch(() => {});
  });
  try {
    await page.reload();
    await expect(tray.locator("summary")).toContainText(label("New reply", "新回答"));
    const retry = tray.getByRole("button", { name: label("Retry", "重试"), exact: true });
    await expect(retry).toBeEnabled({ timeout: 18_000 });
    expect(delayed).toBe(true);
    await expect(page.locator(".composer-wrap .send-button")).toBeDisabled();
    await retry.click();
    await expect(tray.locator("summary strong")).toHaveText([label("Original reply", "原回答"), label("New reply", "新回答")]);
  } finally {
    resume();
  }
  await expect(editor).toHaveValue(draft);
  await expect(page.locator(".composer-wrap .send-button")).toBeEnabled();
  expect(posted).toEqual([]);
});

test("reviews both draft excerpts in place and adjusts only the second reply's citation", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (target: Locator) => isMobile ? target.tap() : target.click();
  const { thread, runsUrl, original, revised, originals, pointers, messages } = await comparisonExcerpts(request, label);
  const posted: string[] = [];
  page.on("request", req => { if (req.method() === "POST" && req.url() === runsUrl) posted.push(req.url()); });
  await page.addInitScript(zh => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    localStorage.setItem("alcuin-theme", zh ? "dark" : "light");
  }, isMobile);
  await page.goto("/studio?thread=" + thread.id);
  const draft = label("Do both replies support this conclusion?", "两条回答都能支持这个结论吗？");
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const tray = page.locator("section[data-draft-key]");
  const send = page.locator(".composer-wrap .send-button");
  await editor.fill(draft);
  await activate(page.getByRole("button", { name: label("Compare replies", "对比回答"), exact: true }));
  await activate(page.getByRole("button", { name: label("Quote both replies", "引用两条回答"), exact: true }));
  await expect(tray.locator("summary")).toHaveCount(2);
  const preview = api + "/search/messages/preview";
  await page.route(preview, route => route.request().postDataJSON().run_id === revised.run_id ?
    route.fulfill({ status: 503, json: { detail: "unavailable" } }) : route.continue());
  await page.reload();
  const status = tray.getByRole("status").filter({ hasText: label("Excerpt 2", "片段 2") });
  await expect(status).toContainText(label("Excerpt 2 · Assistant", "片段 2 · 助手"));
  await expect(status).toContainText(label("Couldn’t load excerpt right now", "暂时无法加载消息片段"));
  await expect(status).not.toContainText(revised.run_id);
  await expect(send).toBeDisabled();
  await expect(editor).toHaveValue(draft);
  await expect(tray.locator("summary").first()).toContainText(label("Original reply", "原回答"));
  await page.screenshot({ path: info.outputPath("review-retry.png"), scale: "css", animations: "disabled" });
  await page.unroute(preview);
  await activate(tray.getByRole("button", { name: label("Retry", "重试"), exact: true }));
  await expect(tray.locator("summary").nth(1)).toContainText(label("New reply", "新回答"));
  await expect(send).toBeEnabled();

  const review = label("Review original", "核对原文");
  const dialog = page.getByRole("dialog", { name: review, exact: true });
  const next = dialog.getByRole("button", { name: label("Next excerpt", "下一段引文") });
  const previous = dialog.getByRole("button", { name: label("Previous excerpt", "上一段引文") });
  const origin = page.locator("dialog.citation-origin-dialog");
  await activate(tray.locator("summary").first());
  await activate(tray.locator("details").first().getByRole("button", { name: review }));
  async function checkSource(source: ExecutionEvent, other: ExecutionEvent, position: number) {
    await expect(dialog.locator("header")).toContainText(position + " / 2");
    await expect(dialog.locator("header")).toContainText(position === 1 ? label("Original reply", "原回答") : label("New reply", "新回答"));
    const number = dialog.locator("mark").getByRole("button");
    await expect(number).toHaveText("1");
    await expect(dialog).not.toContainText("[[cite:");
    await expect(number).toHaveAccessibleName(new RegExp(String(source.payload.label)));
    const cited = dialog.getByRole("group", { name: label("Cited in this passage", "这段话的来源") });
    await expect(cited).toContainText(source.payload.label);
    await expect(cited).not.toContainText(other.payload.label);
    const trigger = position === 1 ? number : cited.getByRole("button");
    await page.screenshot({ path: info.outputPath("review-" + position + ".png"), scale: "css", animations: "disabled" });
    await activate(trigger);
    await expect(origin).toContainText(source.payload.snippet);
    await expect(origin).not.toContainText(other.payload.snippet);
    await page.keyboard.press("Escape");
    await expect(origin).toBeHidden();
    await expect(trigger).toBeFocused();
  }
  await checkSource(original, revised, 1);
  await expect(previous).toBeDisabled();
  // Leave the second page while its context is still loading. The first
  // page remains usable and the late result must never replace its sources.
  const contextUrl = api + "/search/messages/context";
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  await page.route(contextUrl, async route => {
    if (route.request().postDataJSON().run_id !== revised.run_id) return route.continue();
    const response = await route.fetch();
    waiting = true;
    await held;
    await route.fulfill({ response });
  });
  try {
    if (isMobile) await activate(next);
    else await page.keyboard.press("ArrowRight");
    await expect.poll(() => waiting).toBe(true);
    await expect(dialog.locator("mark")).toHaveCount(0);
    if (isMobile) await activate(previous);
    else await page.keyboard.press("ArrowLeft");
    await expect(dialog.locator("header")).toContainText("1 / 2");
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(dialog.locator("mark")).toContainText("City Archives");
  if (isMobile) await activate(next);
  else await page.keyboard.press("ArrowRight");
  await checkSource(revised, original, 2);
  await expect(next).toBeDisabled();
  await activate(previous);
  await expect(dialog.locator("mark")).toContainText("City Archives");
  await activate(next);
  await activate(dialog.getByRole("button", { name: label("Adjust excerpt", "调整引文") }));
  await expect(previous).toBeDisabled();
  const field = dialog.getByRole("textbox", { name: label("Select source text", "选择原文") });
  const raw = originals[1]!.excerpt;
  const display = raw.replace("[[cite:s1]]", "[1]");
  await expect(field).toHaveValue(display);
  const use = dialog.getByRole("button", { name: label("Use selection", "使用选段") });
  const from = display.indexOf("composes");
  expect(from).toBeGreaterThan(0);
  const select = async (end: number) => field.evaluate((el: HTMLTextAreaElement, range) => {
    el.focus();
    el.setSelectionRange(range.from, range.end);
  }, { from, end });
  await select(display.indexOf("[1]") + 2);
  await expect(use).toBeDisabled();
  await expect(dialog.getByRole("status")).toContainText(label("citation numbers", "引用编号"));
  await select(display.length);
  await expect(use).toBeEnabled();
  await page.screenshot({ path: info.outputPath("review-selection.png"), scale: "css", animations: "disabled" });
  await page.route(preview, async route => {
    const response = await route.fetch();
    const part = await response.json();
    await route.fulfill({ response, json: { ...part, excerpt: part.excerpt.replace("composes", "CHANGED!") } });
  }, { times: 1 });
  await activate(use);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await activate(use);
  await expect(dialog).toBeHidden();
  const focus = tray.locator("details").nth(1).getByRole("button", { name: review });
  await expect(focus).toBeFocused();
  await expect(tray.locator("details").last().locator("blockquote")).toBeInViewport();
  await expect(focus).toBeInViewport();
  await expect(editor).toHaveValue(draft);
  expect(posted).toHaveLength(0);
  const accepted = page.waitForResponse(r => r.request().method() === "POST" && r.url() === runsUrl);
  await activate(send);
  const response = await accepted;
  expect(response.status()).toBe(202);
  const start = [...raw.slice(0, from)].length;
  expect(response.request().postDataJSON()).toMatchObject({ input: draft, message_references: [pointers[0], { ...pointers[1], start }] });
  const run = await response.json();
  const sent = (await messages()).find(m => m.run_id === run.id && m.role === "user");
  expect(sent?.parts.filter(p => p.type === "message_reference")).toMatchObject([
    originals[0], { ...originals[1], start, excerpt: raw.slice(from) },
  ]);
  expect(posted).toHaveLength(1);
});
