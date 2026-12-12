import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { ExecutionEvent, Run, Task, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function expectStepHighlight(reply: Locator, excerpt: string) {
  await expect.poll(() => reply.evaluate(el => {
    const panel = el.closest(".task-canvas-body");
    if (!panel) return "";
    const color = getComputedStyle(el, "::highlight(alcuin-task-quote)").backgroundColor;
    if (!color || color === "rgba(0, 0, 0, 0)") return "";
    const bounds = panel.getBoundingClientRect();
    return Array.from(CSS.highlights.get("alcuin-task-quote") ?? [])
      .filter(range => el.contains(range.startContainer))
      .filter(range => [...(range as Range).getClientRects()].every(
        rect => rect.top >= bounds.top && rect.bottom <= bounds.bottom,
      ))
      .map(range => range.toString()).join("");
  })).toBe(excerpt);
}

async function createCompletedTask(request: APIRequestContext, zh: boolean, scenario: "base" | "unicode" | "extended" = "base") {
  async function post(path: string, data?: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const source = await post("/knowledge/sources", { name: "Handover " + randomUUID() });
  const doc = await post(`/knowledge/sources/${source.id}/documents`, {
    title: zh ? "周六交班手册" : "Saturday handover handbook",
    content: (scenario === "unicode" ? "📋 " : "") + (zh ? "周六交班由值班负责人签字确认。" : "The duty lead signs the Saturday handover log."),
    metadata: { page_number: 1 },
  });
  expect(doc.indexed).toBe(true);
  const catalog = await request.get(api + "/extensions", { headers });
  expect(catalog.ok()).toBe(true);
  const tools = ["web.search", "knowledge.search"];
  const extensions = (await catalog.json() as Array<{
    manifest_id: string; manifest: { contributions: { tools?: { name: string }[] } };
  }>).filter(ext => ext.manifest.contributions.tools?.some(tool => tools.includes(tool.name))).map(ext => ext.manifest_id);
  const agent = await post("/agents", {
    slug: "task-reader-" + randomUUID(), definition: {
      identity: { name: "Handover editor" }, instructions: "Cite the source for each step.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
      tools, extensions, knowledge: [source.id],
    },
  });
  await post(`/agents/${agent.id}/publish`);
  const goal = zh ? "准备交班简报" : "Prepare a handover brief";
  const thread = await post("/threads", { agent_id: agent.id, title: goal });
  const created: Task = await post(`/threads/${thread.id}/tasks`, {
    goal, steps: [
      { title: zh ? "核对交班要求" : "Check the handover requirements",
        description: "Look up the Saturday handover policy." + (scenario === "extended" ? " [extended-handbook]" : "") },
      { title: zh ? "确认平台能力" : "Confirm platform capabilities", description: "Cite the public platform overview." },
    ],
  });
  await post(`/tasks/${created.id}/commands`, {
    command: "start", expected_revision: created.revision, idempotency_key: randomUUID(),
  });
  async function read(): Promise<Task> {
    const response = await request.get(api + "/tasks/" + created.id, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
  const task = await read();
  const records = await Promise.all(task.plan.steps.map(async step => {
    const runId = step.attempts[0]?.run_id;
    if (!runId) throw new Error("Missing run for completed step " + step.title);
    const response = await request.get(api + "/runs/" + runId, { headers });
    expect(response.ok()).toBe(true);
    const { events } = await response.json() as { events: ExecutionEvent[] };
    const event = events.find(event => event.type === "citation.created" && event.payload.citation_id === "s1");
    if (!event) throw new Error("Step did not persist citation s1");
    expect(step.evidence).toContainEqual(expect.objectContaining({ kind: "citation", resource_id: event.id }));
    return { event, label: String(event.payload.label), snippet: String(event.payload.snippet), title: step.title, runId };
  }));
  expect(records[0].runId).not.toBe(records[1].runId);
  expect(records[0].snippet).not.toBe(records[1].snippet);
  return { task, records };
}

test("reads each Task step's own citation and returns to its evidence row", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { task, records } = await createCompletedTask(request, zh);
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/studio?thread=" + task.thread_id);
  const openResult = page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true });
  if (zh) await openResult.tap();
  else await openResult.press("Enter");
  const canvas = page.locator(".task-canvas");
  await expect(canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ })).toHaveAttribute("aria-selected", "true");
  await expect(canvas.locator(".task-result > header h3")).toBeFocused();
  await canvas.getByRole("tab", { name: zh ? /证据/ : /Evidence/ }).click();
  async function capture(name: string) {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    await info.attach(name, { path, contentType: "image/png" });
  }
  await expect(canvas.locator(".task-evidence-group")).toHaveCount(2);
  await expect(canvas.locator(".task-checkpoints")).not.toHaveAttribute("open");
  await capture("task-evidence-by-step");
  for (const [i, record] of records.entries()) {
    const row = canvas.locator(`li[data-kind="citation"][data-resource-id="${record.event.id}"] button[aria-haspopup="dialog"]`);
    await expect(canvas.locator(".task-evidence-group").filter({ has: page.locator(`li[data-resource-id="${record.event.id}"]`) })).toContainText(record.title);
    await expect(row).toBeVisible();
    const [origin] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/citation-origin")),
      row.click(),
    ]);
    expect(origin.ok()).toBe(true);
    expect(origin.request().postDataJSON()).toMatchObject({ run_id: record.runId, event_id: record.event.id });
    const dialog = page.locator("dialog.citation-origin-dialog");
    await expect(dialog).toContainText(record.snippet);
    await expect(dialog.locator(".citation-origin-question")).toContainText(record.title);
    if (i === 0) {
      const [passage] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith("/citation-passage")),
        dialog.getByRole("button", { name: zh ? "阅读上下文" : "Read in context", exact: true }).click(),
      ]);
      expect(passage.status()).toBe(200);
      expect(passage.request().postDataJSON()).toEqual({ run_id: record.runId, event_id: record.event.id });
      expect((await passage.json()).excerpt).toBe(record.snippet);
      await expect(dialog.locator(".citation-passage-text mark")).toHaveText(record.snippet);
      await capture("task-source-record");
      await page.keyboard.press("Escape");
    } else {
      await dialog.getByRole("button", { name: zh ? "返回原处" : "Go back", exact: true }).click();
    }
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeFocused();
    await expect(row).toBeInViewport();
  }
  await canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ }).click();
  const result = canvas.locator(".task-result");
  for (const i of [1, 0]) {
    const record = records[i];
    const container = i ? result : result.locator(".task-result-step").filter({ hasText: record.title });
    if (!i) {
      const disclosure = container.getByRole("button", { name: new RegExp(record.title) });
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await expect(container.locator(".citation-inline")).toHaveCount(0);
      if (zh) await disclosure.tap();
      else await disclosure.press("Enter");
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    }
    const marker = container.locator(".citation-inline").first();
    await marker.click();
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview).toContainText(record.snippet);
    await expect(preview).not.toContainText(records[1 - i].snippet);
    if (i === 1) {
      await preview.getByRole("button", { name: zh ? "查看检索记录" : "View retrieval record", exact: true }).click();
      const origin = page.locator("dialog.citation-origin-dialog");
      await expect(origin).toContainText(record.snippet);
      await origin.getByRole("button", { name: zh ? "在对话中查看" : "Show in conversation", exact: true }).click();
      const turn = page.locator('.conversation-turn[data-source-current="true"]');
      await expect(turn).toHaveAttribute("data-run-id", record.runId);
      await expect(turn).toBeFocused();
      if (zh) await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
      await page.getByRole("button", { name: zh ? "返回刚才的位置" : "Back to previous position", exact: true }).click();
      if (zh) await expect(page.locator("#mobile-canvas-tab")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#canvas-tab-task")).toHaveAttribute("aria-selected", "true");
      await expect(canvas.getByRole("tab", { name: zh ? /结果/ : /Result/ })).toHaveAttribute("aria-selected", "true");
    } else {
      await capture("task-earlier-step-citation");
      await page.keyboard.press("Escape");
    }
    await expect(marker).toBeFocused();
    await expect(marker).toBeInViewport();
  }
  await expect(canvas.locator(".task-canvas-footer")).toBeHidden();
  await capture("task-step-results");
});

test("quotes the task result and an earlier step in one follow-up", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const activate = (control: Locator) => zh ? control.tap() : control.click();
  // A supplementary character makes the earlier step's Unicode offset differ from selectionStart.
  const { task, records } = await createCompletedTask(request, zh, "unicode");
  const threadUrl = api + "/threads/" + task.thread_id;
  async function messages(): Promise<ThreadMessage[]> {
    const response = await request.get(threadUrl, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json()).messages;
  }
  const history = await messages();
  const quotes = [records[1], records[0]].map(({ runId, title }, index) => {
    const source = history.find(message => message.run_id === runId && message.role === "assistant");
    if (!source) throw new Error("Missing saved task reply for " + runId);
    const original = source.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("");
    const excerpt = index === 0 ? "governed tools" : zh ? "值班负责人" : "duty lead";
    const offset = original.indexOf(excerpt);
    expect(offset).toBeGreaterThan(0);
    const start = [...original.slice(0, offset)].length;
    if (index === 1) expect(start).toBeLessThan(offset);
    const pointer = { thread_id: task.thread_id, run_id: runId, role: "assistant", start, end: start + [...excerpt].length };
    const number = 2 - index;
    const step = zh ? `第 ${number} 步` : `Step ${number}`;
    return { title, step, original, excerpt, offset, pointer, created_at: source.created_at };
  });

  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const submitted: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) submitted.push(req.url());
  });
  await page.goto("/studio?thread=" + task.thread_id);
  const question = zh ? "这两条信息对交班有什么影响？" : "How do these two details affect the handover?";
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await editor.fill(question);
  await activate(page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true }));
  const result = page.locator(".task-result");
  const picker = page.getByRole("dialog", { name: zh ? "引用回复片段" : "Quote a reply" });
  const raw = picker.getByRole("textbox", { name: zh ? "回复原文" : "Reply source" });
  const tray = page.locator("section[data-draft-key]");
  for (const [i, quote] of quotes.entries()) {
    if (i === 1) {
      if (zh) await page.locator("#mobile-canvas-tab").tap();
      const disclosure = result.locator(".task-result-step").getByRole("button", { name: new RegExp(quote.title) });
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
      await activate(disclosure);
    }
    const trigger = result.locator(`[data-step-reply="${quote.pointer.run_id}"]`)
      .getByRole("button", { name: zh ? "引用追问" : "Quote and ask", exact: true });
    await expect(result.locator(`[data-step-reply="${quote.pointer.run_id}"] .citation-inline`)).toHaveAttribute("data-citation-number", "1");
    await activate(trigger);
    await expect(raw).toHaveValue(quote.original.replace("[[cite:s1]]", "[1]"));
    if (i === 0) {
      await activate(picker.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }));
      await expect(picker).toBeHidden();
      await expect(trigger).toBeFocused();
      await expect(tray).toHaveCount(0);
      await activate(trigger);
      await expect(raw).toHaveValue(quote.original.replace("[[cite:s1]]", "[1]"));
    }
    await raw.evaluate((el: HTMLTextAreaElement, pos) => el.setSelectionRange(pos, pos), quote.offset);
    for (const _ of quote.excerpt) await raw.press("Shift+ArrowRight");
    await expect(picker.getByRole("status")).toContainText([...quote.excerpt].length + " /");
    await activate(picker.getByRole("button", { name: zh ? "添加引用" : "Add quote", exact: true }));
    await expect(picker).toBeHidden();
    if (zh) await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(question);
    await expect(tray.locator("blockquote")).toHaveText(quotes.slice(0, i + 1).map(item => item.excerpt));
    expect(submitted).toEqual([]);
  }

  async function capture(name: string) {
    const path = info.outputPath(name + ".png");
    await page.screenshot({ path, animations: "disabled", scale: "css" });
    await info.attach(name, { path, contentType: "image/png" });
  }
  async function checkSummaries(container: Locator) {
    await expect(container.locator("details")).toHaveCount(quotes.length);
    for (const [i, quote] of quotes.entries()) {
      const summary = container.locator("details summary").nth(i);
      await expect(summary).toBeVisible();
      await expect(summary).toContainText(quote.step);
      await expect(summary).toContainText(quote.title);
    }
  }
  const viewStep = (details: Locator) => details.getByRole("button", { name: zh ? "查看这一步" : "View step", exact: true });
  const preview = page.locator("dialog.citation-preview");
  async function visitStep(details: Locator, quote: typeof quotes[number], stage: "draft" | "sent" | "inline" | "list") {
    const fromSource = stage === "inline" || stage === "list";
    const trigger = viewStep(details);
    if (zh) await trigger.tap();
    else await trigger.press("Enter");
    if (zh) {
      await expect(page.locator("#mobile-canvas-tab")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#studio-conversation-panel")).toBeHidden();
    }
    const reader = page.locator("[data-task-quote-reader]");
    if (stage === "sent") {
      await activate(reader.getByRole("button", { name: zh ? "重试" : "Retry", exact: true }));
    }
    const target = reader.locator(".task-result");
    const reply = target.locator(`[data-step-reply="${quote.pointer.run_id}"] .markdown-artifact`);
    await expect(reply).toBeVisible();
    await expect(reply).toContainText(quote.excerpt);
    await expect(reply).toBeInViewport();
    await expect(target.locator(":scope > header")).toContainText(quote.step);
    await expect(target.locator(":scope > header")).toContainText(quote.title);
    await expect(target.locator("[data-step-reply]")).toHaveCount(1);
    await expectStepHighlight(reply, quote.excerpt);
    if (stage !== "draft") {
      // The composer now supplies guidance to a different task. It must stay read-only for quotes.
      await expect(reader.locator("[data-reply-quote-trigger]")).toHaveCount(0);
    }
    if (fromSource) await expect(preview).toBeHidden();
    const backName = fromSource ? (zh ? "返回来源" : "Back to source") : (zh ? "返回引用" : "Back to quote");
    const back = reader.getByRole("button", { name: backName, exact: true });
    await expect(back).toBeVisible();
    await capture(`task-${stage}-quote-step`);
    if (stage === "inline") {
      const marker = reply.locator(".citation-inline");
      await activate(marker);
      await expect(preview).toContainText(records[0].snippet);
      await activate(preview.getByRole("button", { name: zh ? "查看检索记录" : "View retrieval record", exact: true }));
      const record = page.locator("dialog.citation-origin-dialog");
      await expect(record.locator(".citation-origin-question")).toContainText(quote.title);
      await activate(record.getByRole("button", { name: zh ? "阅读上下文" : "Read in context", exact: true }));
      await expect(record.locator(".citation-passage-text mark")).toHaveText(records[0].snippet);
      await capture("task-source-handbook");
      await activate(record.getByRole("button", { name: zh ? "在对话中查看" : "Show in conversation", exact: true }));
      const original = page.locator('.conversation-turn[data-source-current="true"]');
      await expect(original).toHaveAttribute("data-run-id", quote.pointer.run_id);
      await expect(original).toBeFocused();
      await activate(page.getByRole("button", { name: zh ? "返回刚才的位置" : "Back to previous position", exact: true }));
      await expect(marker).toBeFocused();
      await expectStepHighlight(reply, quote.excerpt);
    }
    if (!zh && stage === "draft") await page.keyboard.press("Escape");
    else await activate(back);
    if (zh) {
      await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("#studio-canvas-panel")).toBeHidden();
    }
    await expect(trigger).toBeFocused();
    await expect(trigger).toBeInViewport();
    await expect(reader).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => CSS.highlights.has("alcuin-task-quote"))).toBe(false);
    await capture(`task-${stage}-quote-return`);
    expect(submitted).toEqual(stage === "draft" ? [] : [threadUrl + "/runs"]);
  }

  await checkSummaries(tray);
  await capture("task-draft-origins");
  const draft = tray.locator("details").first();
  await activate(draft.locator("summary"));
  const reviewName = zh ? "核对原文" : "Review original";
  const review = draft.getByRole("button", { name: reviewName, exact: true });
  await activate(review);
  const dialog = page.getByRole("dialog", { name: reviewName });
  await expect(dialog.locator("header")).toContainText(quotes[0].step + " · " + quotes[0].title);
  await activate(dialog.getByRole("button", { name: zh ? "关闭" : "Close", exact: true }));
  await expect(review).toBeFocused();
  await visitStep(draft, quotes[0], "draft");
  await expect(editor).toHaveValue(question);
  await expect(tray.locator("blockquote")).toHaveText(quotes.map(quote => quote.excerpt));
  await checkSummaries(tray);

  const receipt = page.waitForResponse(res => res.url() === threadUrl + "/runs" && res.request().method() === "POST");
  await activate(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  const payload = accepted.request().postDataJSON();
  expect(payload.input).toBe(question);
  expect(payload.message_references).toEqual(quotes.map(item => item.pointer));
  const followup: Run = await accepted.json();
  expect(followup.thread_id).toBe(task.thread_id);
  await expect.poll(async () => {
    const response = await request.get(api + "/runs/" + followup.id, { headers });
    expect(response.ok()).toBe(true);
    return (await response.json() as Run).status;
  }, { timeout: 30_000 }).toBe("completed");
  expect(submitted).toEqual([threadUrl + "/runs"]);
  const sent = (await messages()).find(message => message.run_id === followup.id && message.role === "user");
  expect(sent?.parts.filter(part => part.type === "message_reference")).toMatchObject(
    quotes.map(({ pointer, excerpt, created_at }) => ({ ...pointer, excerpt, created_at })),
  );
  const followupTurn = page.locator(`.conversation-turn[data-run-id="${followup.id}"]`);
  const answer = followupTurn.locator(".agent-turn");
  const markers = answer.locator(".markdown-answer .citation-inline");
  // The answer should become traceable when it finishes, without reloading.
  for (const [i, quote] of quotes.entries()) {
    await expect(markers.nth(i)).toHaveAccessibleName(new RegExp(quote.title));
  }

  // The current plan no longer owns either quoted run when the conversation reopens.
  const newer = await request.post(threadUrl + "/tasks", {
    headers, data: { goal: zh ? "安排下一次交班" : "Schedule the next handover", steps: [{ title: zh ? "选择日期" : "Pick a date" }] },
  });
  expect(newer.ok(), await newer.text()).toBe(true);
  const plan: Task = await newer.json();
  expect(plan.thread_id).toBe(task.thread_id);
  expect(plan.id).not.toBe(task.id);
  await page.reload();
  const turn = followupTurn.locator(".user-turn");
  await expect(turn).toContainText(question);
  await checkSummaries(turn);
  for (const [i, { pointer, excerpt }] of quotes.entries()) {
    const details = turn.locator("details").nth(i);
    await activate(details.locator("summary"));
    await expect(details.locator("blockquote")).toHaveText(excerpt);
    await expect(viewStep(details)).toBeVisible();
    const link = details.getByRole("link", { name: zh ? "查看原消息" : "Open original message" });
    await expect(link).toBeVisible();
    const href = await link.evaluate((el: HTMLAnchorElement) => el.href);
    expect(Object.fromEntries(new URL(href).searchParams)).toMatchObject({
      thread: task.thread_id, run: pointer.run_id, speaker: "assistant", start: String(pointer.start), end: String(pointer.end),
    });
  }
  await page.route(api + "/tasks/" + task.id, route => route.fulfill({ status: 503 }), { times: 1 });
  await visitStep(turn.locator("details").nth(1), quotes[1], "sent");
  await checkSummaries(turn);
  const activeStep = page.getByText(zh ? "选择日期" : "Pick a date", { exact: true }).first();
  await expect(activeStep).toBeVisible();
  await expect(turn.locator("blockquote")).toHaveText(quotes.map(quote => quote.excerpt));

  await expect(markers).toHaveCount(2);
  async function checkPreview(index: number) {
    const quote = quotes[index];
    await expect(preview.locator(".citation-preview-steps [role=status]")).toHaveText(`${index + 1} / 2`);
    await expect(preview).toContainText(quote.step);
    await expect(preview).toContainText(quote.title);
    await expect(preview.locator(".citation-excerpt")).toHaveText(quote.excerpt);
    await expect(preview.locator(".citation-preview-passage")).toHaveCount(0);
    const original = preview.getByRole("link", { name: zh ? "查看原消息" : "Open original message" });
    await expect(original).toBeVisible();
    await expect(original).toHaveAttribute("href", new RegExp("run=" + quote.pointer.run_id));
    await expect(viewStep(preview)).toBeVisible();
  }
  await activate(markers.first());
  await checkPreview(0);
  await activate(preview.getByRole("button", { name: zh ? "下一个来源" : "Next source", exact: true }));
  await checkPreview(1);
  await visitStep(preview, quotes[1], "inline");
  await checkPreview(1);
  await activate(preview.getByRole("button", { name: zh ? "关闭证据" : "Close evidence", exact: true }));
  await expect(preview).toBeHidden();
  await expect(markers.nth(1)).toBeFocused();
  await expect(markers.nth(1)).toBeInViewport();

  const list = answer.locator(".markdown-answer ~ .citation-sources");
  const toggle = list.locator(".citation-sources-toggle");
  if (await toggle.getAttribute("aria-expanded") !== "true") await activate(toggle);
  const rows = list.locator(".citation-source-row");
  await expect(rows).toHaveCount(2);
  for (const [i, quote] of quotes.entries()) {
    await expect(rows.nth(i)).toBeVisible();
    await expect(rows.nth(i)).toContainText(quote.step);
    await expect(rows.nth(i)).toContainText(quote.title);
  }
  const firstRow = rows.first();
  if (await firstRow.getAttribute("aria-expanded") !== "true") await activate(firstRow);
  const item = list.locator("li[data-citation-event]").first();
  await expect(item.locator(".citation-excerpt")).toHaveText(quotes[0].excerpt);
  await visitStep(item, quotes[0], "list");
  await expect(item.locator(".citation-excerpt")).toBeInViewport({ ratio: 0.98 });
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(firstRow).toHaveAttribute("aria-expanded", "true");
  await expect(activeStep).toBeVisible();
  expect(submitted).toEqual([threadUrl + "/runs"]);

  // An old or inconsistent readback must not give one source the other step's identity.
  await page.route(threadUrl, async route => {
    const response = await route.fetch();
    const detail = await response.json();
    const input = (detail.messages as ThreadMessage[]).find(m => m.role === "user" && m.run_id === followup.id)!;
    const first = input.parts.find(part => part.type === "message_reference")!;
    first.excerpt = "x".repeat([...first.excerpt].length);
    await route.fulfill({ response, json: detail });
  });
  await page.reload();
  await expect(markers.nth(1)).toHaveAccessibleName(new RegExp(quotes[1].title));
  await activate(markers.first());
  await expect(preview.locator(".citation-excerpt")).toHaveText(quotes[0].excerpt);
  await expect(viewStep(preview)).toHaveCount(0);
  await expect(preview.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt" })).toHaveCount(0);
  await expect(preview.getByRole("link", { name: zh ? "查看原消息" : "Open original message" })).toBeVisible();
  await activate(preview.getByRole("button", { name: zh ? "下一个来源" : "Next source", exact: true }));
  await checkPreview(1);
  expect(submitted).toEqual([threadUrl + "/runs"]);
});

test("asks from a past step, adjusts the cited words and keeps the existing question", async ({ page, request, isMobile }, info) => {
  test.setTimeout(90_000);
  const zh = isMobile;
  const activate = (control: Locator) => zh ? control.tap() : control.click();
  const { task, records } = await createCompletedTask(request, zh, "unicode");
  const threadUrl = api + "/threads/" + task.thread_id;
  const runs = threadUrl + "/runs";
  const step = records[0]!;
  const response = await request.get(runs + "/" + step.runId + "/reply", { headers });
  expect(response.ok()).toBe(true);
  const original: string = (await response.json()).text;
  const excerpt = zh ? "值班负责人" : "duty lead";
  const more = zh ? "签字确认" : " signs";
  const offset = original.indexOf(excerpt + more);
  expect(offset).toBeGreaterThan(0);
  const start = [...original.slice(0, offset)].length;
  expect(start).toBeLessThan(offset);
  const pointer = { thread_id: task.thread_id, run_id: step.runId, role: "assistant", start, end: start + [...excerpt].length };
  const quoted = await request.post(runs, { headers, data: {
    input: zh ? "谁来交接？" : "Who handles the handover?", message_references: [pointer],
  } });
  expect(quoted.status()).toBe(202);
  const run: Run = await quoted.json();
  await expect.poll(async () => {
    const result = await request.get(api + "/runs/" + run.id, { headers });
    expect(result.ok()).toBe(true);
    return (await result.json() as Run).status;
  }, { timeout: 30_000 }).toBe("completed");
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
  }, zh);
  const submitted: string[] = [];
  page.on("request", req => { if (req.url() === runs && req.method() === "POST") submitted.push(req.url()); });
  await page.goto("/studio?thread=" + task.thread_id);
  const turn = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const question = zh ? "确认前需要准备什么？" : "What should be ready before sign-off?";
  await editor.fill(question);
  const sent = turn.locator(".user-turn details");
  await activate(sent.locator("summary"));
  await activate(sent.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt" }));
  await expect(editor).toBeFocused();
  const tray = page.locator("section[data-draft-key]");
  await expect(tray.locator("blockquote")).toHaveText(excerpt);
  await activate(tray.getByRole("button", { name: zh ? "移除片段" : "Remove excerpt" }));
  await activate(turn.locator(".agent-turn .citation-inline").first());
  const preview = page.locator("dialog.citation-preview");
  await expect(preview.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt" })).toBeVisible();
  await activate(preview.getByRole("button", { name: zh ? "查看这一步" : "View step" }));
  const reader = page.locator("[data-task-quote-reader]");
  const trigger = reader.getByRole("button", { name: zh ? "引用追问" : "Quote and ask", exact: true });
  await expectStepHighlight(reader.locator(".markdown-artifact"), excerpt);
  await expect(reader.locator(".citation-inline")).toHaveAttribute("data-citation-number", "1");
  await expect(trigger).toBeInViewport({ ratio: .98 });
  await page.screenshot({ path: info.outputPath("ask-from-step.png"), animations: "disabled", scale: "css" });
  const picker = page.getByRole("dialog", { name: zh ? "引用回复片段" : "Quote a reply" });
  const field = picker.getByRole("textbox");
  const selected = () => field.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd));
  await activate(trigger);
  await expect.poll(selected).toBe(excerpt);
  await expect(field).toHaveValue(original.replace("[[cite:s1]]", "[1]"));
  await activate(picker.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }));
  await expect(trigger).toBeFocused();
  await expect(tray).toHaveCount(0);
  await activate(trigger);
  await expect.poll(selected).toBe(excerpt);
  for (const _ of more) await field.press("Shift+ArrowRight");
  await expect.poll(selected).toBe(excerpt + more);
  await activate(picker.getByRole("button", { name: zh ? "添加引用" : "Add quote", exact: true }));
  await expect(reader).toHaveCount(0);
  await expect(preview).toHaveCount(0);
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue(question);
  await expect(tray.locator("blockquote")).toHaveText(excerpt + more);
  await expect(tray.locator("summary")).toContainText(step.title);
  expect(submitted).toEqual([]);
  const sentRun = page.waitForResponse(res => res.url() === runs && res.request().method() === "POST");
  await activate(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }));
  const accepted = await sentRun;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON().message_references).toEqual([{ ...pointer, end: pointer.end + [...more].length }]);
  const next: Run = await accepted.json();
  const detail = await request.get(threadUrl, { headers });
  expect(detail.ok()).toBe(true);
  const saved = (await detail.json()).messages as ThreadMessage[];
  expect(saved.find(m => m.run_id === next.id && m.role === "user")?.parts)
    .toContainEqual(expect.objectContaining({ type: "message_reference", run_id: step.runId, excerpt: excerpt + more }));
});

test("reads and quotes the cited tail of a long step only when opened", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const { task, records } = await createCompletedTask(request, zh, "extended");
  const [earlier] = records;
  const stored = (task.result?.steps as { summary: string; summary_truncated: boolean }[])[0];
  const passage = zh ? "值班负责人" : "duty lead";
  expect(stored.summary_truncated).toBe(true);
  expect([...stored.summary]).toHaveLength(4_000);
  expect(stored.summary).not.toContain(passage);
  await page.addInitScript(mobile => {
    localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
    localStorage.setItem("alcuin-theme", mobile ? "dark" : "light");
  }, zh);
  const requests: string[] = [];
  let fullText = "";
  await page.route("**/v1/threads/*/runs/*/reply", async route => {
    requests.push(route.request().url());
    const response = await route.fetch();
    const original = await response.json();
    fullText = original.text;
    // Even a matching prefix is insufficient if the response belongs to a different reply.
    if (requests.length === 1) {
      await route.fulfill({ response, json: { ...original, message_id: "wrong-message", text: fullText + "Unrelated" } });
    } else await route.fulfill({ response });
  });
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await page.goto("/studio?thread=" + task.thread_id);
  await page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true }).click();
  const result = page.locator(".task-result");
  const expand = result.locator(".task-result-step > button");
  await expect(expand).toHaveAttribute("aria-expanded", "false");
  expect(requests).toEqual([]);
  await expand.click();
  const step = result.locator(`[data-step-reply="${earlier.runId}"]`);
  const retry = step.getByRole("button", { name: zh ? "重试加载全文" : "Retry full reply" });
  await expect(retry).toBeVisible();
  await expect(step).not.toContainText("Unrelated");
  await expect(step.locator("[data-reply-quote-trigger]")).toHaveCount(0);
  await retry.click();
  await expect(step).toContainText(passage);
  expect(requests).toEqual(Array(2).fill(api + "/threads/" + task.thread_id + "/runs/" + earlier.runId + "/reply"));
  await expect(step.locator(".citation-inline")).toHaveAttribute("data-citation-event", earlier.event.id);
  await step.locator("[data-reply-quote-trigger]").click();
  const picker = page.getByRole("dialog", { name: zh ? "引用回复片段" : "Quote a reply" });
  await expect(picker.getByRole("textbox")).toHaveValue(fullText.replace("[[cite:s1]]", "[1]"));
  await expect(picker.getByRole("button", { name: zh ? "添加引用" : "Add quote" })).toBeDisabled();
  await picker.getByRole("button", { name: zh ? "取消" : "Cancel" }).click();
  await expect(picker).toHaveCount(0);
  const line = step.locator(".markdown-artifact p").filter({ hasText: passage });
  await line.scrollIntoViewIfNeeded();
  await line.evaluate((el, excerpt) => {
    const text = el.firstChild as Text;
    const offset = text.data.indexOf(excerpt);
    const range = new Range();
    range.setStart(text, offset);
    range.setEnd(text, offset + excerpt.length);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
  }, passage);
  const shortcut = page.getByRole("button", { name: zh ? "引用选段" : "Quote selection", exact: true });
  await expect(shortcut).toBeInViewport();
  await page.screenshot({ path: info.outputPath("selection.png"), animations: "disabled", scale: "css" });
  const pending = page.waitForResponse(res => res.url().endsWith("/search/messages/preview"));
  if (zh) await shortcut.tap();
  else await shortcut.click();
  const response = await pending;
  expect(response.status()).toBe(200);
  const start = [...fullText.slice(0, fullText.indexOf(passage))].length;
  expect(start).toBeGreaterThan(4_000);
  expect(response.request().postDataJSON()).toEqual({
    thread_id: task.thread_id, run_id: earlier.runId, role: "assistant", start, end: start + [...passage].length,
  });
  await expect(editor).toBeFocused();
  const tray = page.locator("section[data-draft-key]");
  await tray.locator("summary").click();
  await expect(tray.locator("blockquote")).toHaveText(passage);
  const view = tray.getByRole("button", { name: zh ? "查看这一步" : "View step" });
  await view.click();
  const reader = page.locator("[data-task-quote-reader]");
  const fullReply = reader.locator(".markdown-artifact").filter({ hasText: passage });
  await expect(fullReply).toBeVisible();
  await expectStepHighlight(fullReply, passage);
  const quote = reader.getByRole("button", { name: zh ? "引用追问" : "Quote and ask", exact: true });
  await expect(quote).toBeInViewport({ ratio: .98 });
  await page.screenshot({ path: info.outputPath("long-step-return.png"), animations: "disabled", scale: "css" });
  await quote.click();
  const selected = picker.getByRole("textbox");
  await expect.poll(() => selected.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(passage);
  await picker.getByRole("button", { name: zh ? "取消" : "Cancel", exact: true }).click();
  await expect(quote).toBeFocused();
  await reader.getByRole("button", { name: zh ? "返回引用" : "Back to quote" }).click();
  await expect(view).toBeFocused();
  await expect(tray.locator("blockquote")).toHaveText(passage);
  await expect(editor).toHaveValue("");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // A displayed number is one whole source marker even at the end of a long selection.
  await view.click();
  await expect(reader.locator(".citation-inline")).toHaveAttribute("data-citation-event", earlier.event.id);
  await quote.click();
  const add = picker.getByRole("button", { name: zh ? "添加引用" : "Add quote", exact: true });
  await selected.evaluate((el: HTMLTextAreaElement, word) => {
    el.setSelectionRange(el.value.indexOf(word), el.value.lastIndexOf("[1]"));
  }, passage);
  await selected.press("Shift+ArrowRight");
  await expect(add).toBeDisabled();
  await selected.press("Shift+ArrowRight");
  await selected.press("Shift+ArrowRight");
  await expect(add).toBeEnabled();
  const verified = page.waitForResponse(res => res.url().endsWith("/search/messages/preview"));
  await add.click();
  const end = fullText.lastIndexOf("[[cite:s1]]") + "[[cite:s1]]".length;
  const expected = fullText.slice(fullText.indexOf(passage), end);
  expect(await (await verified).json()).toMatchObject({
    run_id: earlier.runId, start, end: start + [...expected].length, excerpt: expected,
  });
  await expect(editor).toBeFocused();
  await expect(tray.locator("summary")).toHaveCount(2);
  await expect(tray.locator("summary").last()).not.toContainText("[[cite:");
});
