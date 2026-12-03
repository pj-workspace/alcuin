import { randomUUID } from "node:crypto";
import { expect, test, type Locator } from "@playwright/test";
import type { ExecutionEvent, Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("revises a sourced question as a new turn and preserves its original evidence", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const mobile = info.project.name === "mobile";
  const label = (en: string, zh: string) => mobile ? zh : en;
  const activate = (control: Locator) => mobile ? control.tap() : control.click();
  const title = label("Checkout recovery", "结账服务恢复");
  const question = label("What supports this conclusion?", "这项结论有哪些依据？");
  const revised = label("When was the mitigation last verified?", "上次核实缓解措施是什么时候？");
  const parked = label("Draft the next handover.", "整理下一班的交接事项。");

  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const { id }: Thread = await created.json();
  const threadUrl = api + "/threads/" + id;
  const runsUrl = threadUrl + "/runs";
  async function messages(): Promise<ThreadMessage[]> {
    const result = await request.get(threadUrl, { headers });
    expect(result.ok()).toBe(true);
    return (await result.json()).messages;
  }
  async function complete(runId: string) {
    await expect.poll(async () => {
      const result = await request.get(api + "/runs/" + runId, { headers });
      expect(result.ok()).toBe(true);
      return (await result.json() as Run).status;
    }, { timeout: 30_000 }).toBe("completed");
  }
  async function seed(data: Record<string, unknown>): Promise<Run> {
    const result = await request.post(runsUrl, { headers, data });
    expect(result.status()).toBe(202);
    const run: Run = await result.json();
    await complete(run.id);
    return run;
  }

  const source = await seed({ input: "Summarize the current incident." });
  const answer = (await messages()).find(m => m.run_id === source.id && m.role === "assistant")!;
  const text = answer.parts.flatMap(p => p.type === "text" ? [p.text] : []).join("");
  const excerpt = "the mitigation is active";
  const offset = text.indexOf(excerpt);
  expect(offset).toBeGreaterThanOrEqual(0);
  const start = [...text.slice(0, offset)].length;
  const pointer = { thread_id: id, run_id: source.id, role: "assistant", start, end: start + [...excerpt].length };
  const original = await seed({ input: question, message_references: [pointer] });
  const before = await messages();
  expect(before.find(m => m.role === "user" && m.run_id === original.id)?.parts).toContainEqual(
    expect.objectContaining({ type: "message_reference", excerpt }),
  );

  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  const posts: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && /\/v1\/threads\/[^/]+\/runs$/.test(req.url())) posts.push(req.url());
  });
  await page.goto("/studio?thread=" + id);
  const turn = (runId: string) => page.locator(`.conversation-turn[data-run-id="${runId}"]`);
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const action = turn(original.id).getByRole("button", { name: label("Revise question", "改问"), exact: true });
  await editor.fill(parked);
  await activate(action);
  const chip = page.getByRole("group", { name: label("Revising a question", "正在改问") });
  await expect(chip).toBeVisible();
  await expect(chip).toContainText(label("The original exchange stays in this chat.", "原问答会保留。"));
  await expect(editor).toHaveValue(question);
  await editor.fill(revised);
  await activate(chip.getByRole("button", { name: label("Cancel revision", "取消改问") }));
  await expect(chip).toBeHidden();
  await expect(editor).toHaveValue(parked);
  await activate(action);
  await expect(editor).toHaveValue(question);
  await editor.fill(revised);
  await page.reload();
  await expect(chip).toBeVisible();
  await expect(editor).toHaveValue(revised);
  expect(posts).toEqual([]);
  expect(await messages()).toEqual(before);
  await page.screenshot({ path: info.outputPath("revising-question.png"), animations: "disabled" });

  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(page.getByRole("button", { name: label("Send message", "发送消息"), exact: true }));
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toMatchObject({ input: revised, revises_run_id: original.id });
  const followup = await accepted.json();
  expect(followup.thread_id).toBe(id);
  expect(followup.id).not.toBe(original.id);
  await complete(followup.id);
  await expect(editor).toHaveValue(parked);
  await expect(turn(followup.id).getByRole("button", { name: label("Revise question", "改问"), exact: true })).toBeEnabled();
  expect(posts).toEqual([runsUrl]);
  const after = await messages();
  expect(after.filter(m => m.run_id !== followup.id)).toEqual(before);
  const newQuestion = after.find(m => m.run_id === followup.id && m.role === "user")!;
  expect(newQuestion.parts).toContainEqual({ type: "question_revision", run_id: original.id, excerpt: question });
  expect(newQuestion.parts.filter(p => p.type === "message_reference")).toEqual([]);

  await page.reload();
  const origin = turn(followup.id).getByRole("link", { name: label("View original question", "查看原提问") });
  await expect(origin).toBeVisible();
  await origin.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("revised-question.png"), animations: "disabled" });
  await activate(origin);
  await expect(turn(original.id).locator(".user-turn")).toBeFocused();
  await expect(turn(original.id).locator(".user-message > p")).toHaveText(question);
  await activate(page.getByRole("link", { name: label("Back to question", "返回提问") }));
  await expect(turn(followup.id).locator(".user-turn")).toBeFocused();
  await expect(origin).toBeInViewport();

  await activate(turn(original.id).locator(".agent-turn .citation-inline").first());
  const citation = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  await expect(citation.locator("blockquote")).toHaveText(excerpt);
  await activate(citation.getByRole("link", { name: label("Open original message", "查看原消息") }));
  await expect(turn(source.id).locator(".agent-turn")).toBeFocused();
});

test("selects a saved reply source for a revision without repeating its web search", async ({ page, request, isMobile }, info) => {
  test.setTimeout(120_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const activate = (button: Locator) => isMobile ? button.tap() : button.click();
  const caseId = "CA-" + randomUUID().slice(0, 8).toUpperCase();
  const query = "City Archives Saturday hours, visitor bulletin " + caseId;
  const title = "City Archives visiting hours";
  const question = label("When does the reading room open?", "阅览室几点开放？");
  const revised = label("What time does it open on Saturdays?", "星期六几点开放？");
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBe(true);
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: label("Visiting the archive", "档案馆开放时间"),
  } });
  expect(created.ok()).toBe(true);
  const { id }: Thread = await created.json();
  const runsUrl = api + "/threads/" + id + "/runs";
  async function events(runId: string) {
    const read = async () => {
      const result = await request.get(api + "/runs/" + runId, { headers });
      expect(result.ok()).toBe(true);
      return result.json() as Promise<Run & { events: ExecutionEvent[] }>;
    };
    await expect.poll(async () => (await read()).status, { timeout: 30_000 }).toBe("completed");
    return (await read()).events;
  }
  const seed = async (data: Record<string, unknown>) => {
    const result = await request.post(runsUrl, { headers, data });
    expect(result.status()).toBe(202);
    return result.json() as Promise<Run>;
  };
  const original = await seed({ input: question, web_query: query });
  const citation = (await events(original.id)).find(event => event.type === "citation.created")!;
  expect(citation.payload.label).toBe(title);
  // The original turn now needs its saved citation events from history.
  const pointers = [{ run_id: original.id, event_id: citation.id }];
  await events((await seed({ input: label("Show the opening hours in the bulletin.", "摘录公告里的开放时间。"), citation_references: pointers })).id);
  const posts: unknown[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url() === runsUrl) posts.push(req.postDataJSON());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), label("en", "zh"));
  await page.goto("/studio?thread=" + id);
  const turn = page.locator(`.conversation-turn[data-run-id="${original.id}"]`);
  await activate(turn.getByRole("button", { name: label("Revise question", "改问"), exact: true }));
  const editor = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await editor.fill(revised);
  const reuse = page.getByRole("button", { name: label("Reuse sources", "沿用原引用") });
  await activate(reuse);
  const source = page.getByRole("button", { name: new RegExp("^" + title), pressed: false });
  await activate(source);
  const selected = page.getByRole("button", { name: new RegExp("^" + title), pressed: true });
  const review = page.getByRole("button", { name: label("Review question sources", "查看提问来源") });
  await expect(review).toContainText(title);
  await activate(selected);
  await expect(review).toHaveCount(0);
  await activate(source);
  await expect(review).toContainText(title);
  await page.reload();
  await expect(reuse).toHaveAttribute("aria-expanded", "false");
  await expect(review).toContainText(title);
  await activate(reuse);
  await expect(selected).toBeVisible();
  const send = page.getByRole("button", { name: label("Send message", "发送消息"), exact: true });
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 480 });
    await editor.focus();
    await expect(selected).toBeInViewport();
    await expect(editor).toBeInViewport();
    await expect(send).toBeInViewport();
    await page.setViewportSize({ width: 390, height: 664 });
  }
  await expect(editor).toBeInViewport();
  await expect(send).toBeInViewport();
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(a => a.playState === "running" && Number.isFinite(a.effect?.getComputedTiming().endTime));
    await Promise.allSettled(finite.map(a => a.finished));
  });
  await page.screenshot({ path: info.outputPath("selected-revision-source.png"), animations: "disabled", scale: "css" });
  await activate(reuse);
  await activate(review);
  const dialog = page.getByRole("dialog", { name: label("Review question sources", "查看提问来源") });
  await expect(dialog.locator("blockquote")).toHaveText(citation.payload.snippet);
  await activate(dialog.getByRole("button", { name: label("Back to question", "返回提问") }));
  await expect(dialog).toBeHidden();
  expect(posts).toEqual([]);
  const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await activate(send);
  const accepted = await receipt;
  expect(accepted.status()).toBe(202);
  expect(accepted.request().postDataJSON()).toMatchObject({ input: revised, revises_run_id: original.id, citation_references: pointers });
  expect(accepted.request().postDataJSON().web_query).toBeUndefined();
  expect(posts).toHaveLength(1);
  const run: Run = await accepted.json();
  const sentEvents = await events(run.id);
  expect(sentEvents.filter(e => e.type === "tool.requested" && e.payload.tool === "web.search")).toEqual([]);
  const lookedUp = await request.get("http://127.0.0.1:9412/_test/web-lookups/" + caseId);
  expect(await lookedUp.json()).toEqual([query]);
  const detail = await request.get(api + "/threads/" + id, { headers });
  expect(detail.ok()).toBe(true);
  const messages: ThreadMessage[] = (await detail.json()).messages;
  const sent = messages.find(message => message.run_id === run.id && message.role === "user")!;
  expect(sent.parts.filter(p => p.type === "citation_reference")).toEqual([
    expect.objectContaining({ ...pointers[0], label: title, snippet: citation.payload.snippet }),
  ]);
});
