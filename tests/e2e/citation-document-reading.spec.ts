import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import type { ExecutionEvent, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function recordKnowledgeAnswer(request: APIRequestContext, zh: boolean) {
  async function post(path: string, data?: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }
  const title = zh ? "周六发布交班手册" : "Saturday release handover guide";
  const question = zh ? "按周六交班知识手册，接班人需要复核什么？" : "What must the incoming owner verify under the Saturday handover policy?";
  const rule = zh ? "交班前，由接班人复核回滚版本，并在值班记录中登记确认时间。" : "Before handover, the incoming owner verifies the rollback version and logs the confirmation time.";
  const sections = zh ? [
    "版本记录。把当前版本和上一稳定版本同时写进交班单，并附上构建记录。接班人应能从交班单直接打开需要复核的版本。",
    "监控窗口。交班人保留发布前半小时的基线，标出从哪个时间点开始观察。下一班据此判断指标变化是否与发布同时发生。",
    "回滚权限。确认实际执行回滚的同事仍有相应权限，交班单上留下当班联系方式，以及未能联系上时可接替的人。",
    "未决事项。每项只写一个尚待验证的问题，附上最近一次观测的结果和时间。已完成的检查另行归档，方便接班人辨认重点。",
    "用户反馈。如果问题来自用户报障，记录页面名称、影响范围和首次报告时间。将复现步骤与推测原因分开，便于值班人员核实。",
    "审批记录。由审批人在发布单上填写决定和条件。若决定暂缓，注明下一次复核需要取得哪些数据，并约好复核时间。",
    "观察结束。交班人和接班人共同确认告警已经恢复、关键路径可以访问，再关闭这次观察窗口并在值班记录中签名。",
    "夜班联系。约定下一次主动报平安的时间。若现场暂时没有新反馈，也应留下最后一次执行检查的时间和结果，方便下一班接续。",
    "后续复盘。保留当时使用的发布单和指标快照，把当天遇到的新问题整理成检查项，交给下次排班的同事试读。",
  ] : [
    "Version history. Put both the current build and the last stable build in the handover log. Link each one to the release record so the incoming owner can verify it.",
    "Monitoring window. Keep a baseline from the half hour before the change. Note when observation began so the next shift can compare like periods.",
    "Rollback access. Confirm who can perform the rollback and how to reach them. Name a substitute for the hours when the owner is off duty.",
    "Open questions. Give each unresolved issue its own entry with an observation and a timestamp. Move completed checks into the handover archive.",
    "User reports. Record the affected screen, the reported impact and when the issue was first noticed. Keep reproduction steps separate from a suspected cause.",
    "Approval. Enter the reviewer's decision and any conditions in the change record. If the release is on hold, agree on the evidence needed for the next review.",
    "Closing the shift. Check alert recovery and the primary user journey together before signing off the observation window.",
    "Follow-up. Keep the release log and its metrics snapshot. Add newly discovered checks to the notes for the next person on duty.",
  ];
  const content = [zh ? "交班前的最后一次确认" : "Release readiness policy", rule, ...sections].join("\n\n");
  const source = await post("/knowledge/sources", { name: title + " " + randomUUID() });
  const imported = await post(`/knowledge/sources/${source.id}/documents`, { title, content });
  expect(imported.indexed).toBe(true);
  const catalog = await request.get(api + "/extensions", { headers });
  expect(catalog.ok()).toBe(true);
  const extensions = (await catalog.json() as { manifest_id: string; manifest: { contributions: { tools?: { name: string }[] } } }[])
    .filter(item => item.manifest.contributions.tools?.some(tool => tool.name === "knowledge.search")).map(item => item.manifest_id);
  const agent = await post("/agents", { slug: "handover-" + randomUUID(), definition: {
    identity: { name: zh ? "交班资料助手" : "Handover assistant" }, instructions: "Use the bound knowledge source.",
    model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
    extensions, tools: ["knowledge.search"], knowledge: [source.id],
  } });
  await post(`/agents/${agent.id}/publish`);
  const thread = await post("/threads", { agent_id: agent.id, title });
  const run = await post(`/threads/${thread.id}/runs`, { input: question });
  async function detail() {
    const result = await request.get(api + "/runs/" + run.id, { headers });
    expect(result.ok()).toBe(true);
    return result.json() as Promise<Run & { events: ExecutionEvent[] }>;
  }
  await expect.poll(async () => (await detail()).status, { timeout: 25_000 }).toBe("completed");
  const { events } = await detail();
  expect(events).toContainEqual(expect.objectContaining({ type: "tool.completed", payload: expect.objectContaining({ tool: "knowledge.search", status: "succeeded" }) }));
  const citation = events.find(e => e.type === "citation.created" && e.payload.snippet?.includes(rule));
  expect(citation?.payload.metadata).toMatchObject({ source_id: source.id, document_id: imported.document.id, chunk_scheme: "contiguous-v1" });
  return { threadId: thread.id as string, citation: citation!, content, question };
}

test("traces a sent quote through an earlier answer to the highlighted document without leaving the chat", async ({ page, request, isMobile }) => {
  test.setTimeout(90_000);
  const { threadId, citation, question } = await recordKnowledgeAnswer(request, isMobile);
  const threadUrl = `${api}/threads/${threadId}`;
  const response = await request.get(threadUrl, { headers });
  expect(response.ok()).toBe(true);
  const messages: ThreadMessage[] = (await response.json()).messages;
  const answer = messages.find(m => m.role === "assistant" && m.run_id === citation.run_id)!;
  const text = answer.parts.flatMap(p => p.type === "text" ? [p.text] : []).join("");
  const marker = `[[cite:${citation.payload.citation_id}]]`;
  expect(text).toContain(marker);
  const end = [...text.slice(0, text.indexOf(marker) + marker.length)].length;
  const sent = await request.post(threadUrl + "/runs", { headers, data: {
    input: isMobile ? "这段话的依据是什么？" : "Where does this passage come from?",
    message_references: [{ thread_id: threadId, run_id: citation.run_id, role: "assistant", start: Math.max(0, end - 300), end }],
  } });
  expect(sent.status()).toBe(202);
  const run: Run = await sent.json();
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json()).status,
    { timeout: 25_000 }).toBe("completed");
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), isMobile ? "zh" : "en");
  await page.goto("/studio?thread=" + threadId);
  const user = page.locator(`.conversation-turn[data-run-id="${run.id}"] .user-turn`);
  await user.locator("summary").click();
  const row = user.getByRole("group", { name: isMobile ? "这段话的来源" : "Cited in this passage" }).getByRole("button");
  await row.click();
  const reader = page.locator("dialog.citation-origin-dialog");
  await expect(reader.locator(".citation-origin-question dd")).toHaveText(question);
  const requestPassage = page.waitForRequest(r => r.method() === "POST" && r.url() === threadUrl + "/citation-passage");
  await reader.getByRole("button", { name: isMobile ? "阅读上下文" : "Read in context" }).click();
  expect((await requestPassage).postDataJSON()).toEqual({ run_id: citation.run_id, event_id: citation.id });
  await expect(reader.locator("mark")).toHaveText(citation.payload.snippet);
  await page.keyboard.press("Escape");
  await expect(row).toBeFocused();
  expect(new URL(page.url()).searchParams.get("thread")).toBe(threadId);
});

test("reads the real document from the citation marker and sources list, retries interruptions and preserves unavailable excerpts", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { threadId, citation, content } = await recordKnowledgeAnswer(request, zh);
  const { snippet } = citation.payload;
  const url = api + "/threads/" + threadId + "/citation-passage";
  const pointer = { run_id: citation.run_id, event_id: citation.id };
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + threadId);
  const answer = page.locator(".agent-turn").last();
  const marker = answer.locator(".citation-inline").first();
  await marker.click();
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") }).first();
  await expect(preview.locator(".citation-excerpt")).toHaveText(snippet);
  const read = { name: zh ? "阅读原文" : "Read in document", exact: true };
  const launch = preview.getByRole("button", read);
  const reader = page.locator("dialog.citation-document-dialog");
  const back = reader.getByRole("button", { name: zh ? "返回" : "Back", exact: true });
  const retry = reader.getByRole("button", { name: zh ? /重试/ : /Retry/i });
  for (const status of [429, 503]) {
    await page.route(url, route => route.fulfill({ status, json: { detail: "Temporary interruption" } }), { times: 1 });
    await (status === 429 ? launch : retry).click();
    await expect(reader.getByRole("alert")).toBeVisible();
    await expect(reader.getByRole("blockquote").first()).toHaveText(snippet);
  }
  const response = page.waitForResponse(r => r.url() === url && r.request().method() === "POST");
  await retry.click();
  const result = await response;
  expect(result.status()).toBe(200);
  expect(result.request().postDataJSON()).toMatchObject(pointer);
  const { before, excerpt, after } = await result.json();
  expect(excerpt).toBe(snippet);
  expect(after.trim().length).toBeGreaterThan(0);
  expect(content).toContain(before + excerpt + after);
  const mark = reader.locator("mark");
  await expect(mark).toHaveText(excerpt);
  expect(await mark.evaluate(el => el.parentElement?.textContent)).toBe(before + excerpt + after);
  await expect(mark).toBeInViewport();
  await page.screenshot({ path: info.outputPath("document-reading.png"), animations: "disabled", scale: "css" });
  await back.click();
  await expect(reader).toBeHidden();
  await expect(launch).toBeFocused();
  await preview.getByRole("button", { name: zh ? "关闭证据" : "Close evidence" }).click();
  await expect(marker).toBeFocused();

  const list = answer.locator("button.citation-sources-toggle").first();
  if (await list.getAttribute("aria-expanded") !== "true") await list.click();
  const item = answer.locator(".citation-source-list > li").filter({ hasText: citation.payload.label }).first();
  const row = item.locator(".citation-source-row");
  if (await row.getAttribute("aria-expanded") !== "true") await row.click();
  const listLaunch = item.getByRole("button", read);
  const listResponse = page.waitForResponse(r => r.url() === url && r.status() === 200);
  await listLaunch.click();
  await listResponse;
  await expect(mark).toHaveText(snippet);
  await page.keyboard.press("Escape");
  await expect(listLaunch).toBeFocused();

  // Referenced sources are immutable through the public API; reproduce its unavailable response without removing a bound document.
  await page.route(url, route => route.fulfill({ status: 422, json: { detail: {
    code: "citation_passage_unavailable", message: "The recorded excerpt could not be located in its original document.",
  } } }), { times: 1 });
  await listLaunch.click();
  await expect(reader.getByRole("status")).toContainText(zh ? "上方仍显示已保存的摘录" : "The saved excerpt is shown above");
  await expect(reader.getByRole("blockquote").first()).toHaveText(snippet);
  await expect(mark).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await back.click();
  await expect(listLaunch).toBeFocused();
});

test("asks about the open excerpt in the current draft and reopens the same document after sending", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { threadId, citation } = await recordKnowledgeAnswer(request, zh);
  const draftText = zh ? "按这条交班要求，接班人要把确认时间记在哪里？" : "Where should the incoming owner record the confirmation time?";
  const runsUrl = api + "/threads/" + threadId + "/runs";
  const submissions: unknown[] = [];
  page.on("request", req => {
    if (req.url() === runsUrl && req.method() === "POST") submissions.push(req.postDataJSON());
  });
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + threadId);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  await draft.fill(draftText);
  const turns = page.locator(".conversation-turn");
  const reader = page.locator("dialog.citation-document-dialog");
  const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
  const read = preview.getByRole("button", { name: zh ? "阅读原文" : "Read in document", exact: true });
  async function openExcerpt() {
    await turns.last().locator(".agent-turn .citation-inline").first().click();
    await read.click();
    await expect(reader.locator("mark")).toHaveText(citation.payload.snippet);
  }
  await openExcerpt();
  expect(await reader.evaluate(el => el.matches(":modal"))).toBe(true);
  const ask = reader.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt", exact: true });
  await expect(ask).toBeInViewport();
  await page.screenshot({ path: info.outputPath("ask-about-open-excerpt.png"), scale: "css", animations: "disabled" });
  // Mobile browsers can require focus during the tap itself to show the software keyboard.
  if (zh) await draft.evaluate(input => {
    window.addEventListener("click", () => {
      input.dataset.focusedDuringTap = String(document.activeElement === input);
    }, { once: true });
  });
  await ask.click();
  if (zh) await expect(draft).toHaveAttribute("data-focused-during-tap", "true");
  await expect(reader).toBeHidden();
  await expect(preview).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(draftText);
  await expect(page).toHaveURL(new RegExp("thread=" + threadId));
  const review = page.getByRole("button", { name: zh ? "查看提问来源" : "Review question sources", exact: true });
  await expect(review).toContainText("1");
  await expect(turns).toHaveCount(1);
  expect(submissions).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("excerpt-followup-draft.png"), scale: "css", animations: "disabled" });
  // A reader can revisit an already-selected excerpt and resume the same draft with the keyboard.
  await openExcerpt();
  await expect(ask).toBeEnabled();
  await ask.focus();
  await ask.press("Enter");
  await expect(reader).toBeHidden();
  await expect(preview).toBeHidden();
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(draftText);
  await expect(review).toContainText(zh ? "已选 1 个来源" : "1 selected source");
  expect(submissions).toHaveLength(0);
  const created = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
  await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
  expect((await created).status()).toBe(202);
  expect(submissions).toEqual([expect.objectContaining({
    input: draftText, citation_references: [{ run_id: citation.run_id, event_id: citation.id }],
  })]);
  await expect(turns).toHaveCount(2);
  await expect(turns.last().locator(".agent-turn .citation-inline").first()).toBeVisible({ timeout: 25_000 });
  await page.reload();
  await expect(turns.last().locator(".user-message")).toContainText(draftText);
  await openExcerpt();
  await expect(reader).toContainText(citation.payload.label);
});
