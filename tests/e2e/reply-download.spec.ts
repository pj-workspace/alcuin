import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { ExecutionEvent } from "@alcuin/contracts";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
const sourceUrl = "https://archive.example.org/visiting-hours";
const sourceTitle = "City Archives visiting hours";
const passage = "The City Archives reading room opens at 10 am on Saturdays.";

test("save a previous reply with its own evidence and retry a failed download", async ({ page, request, isMobile }, info) => {
  test.setTimeout(100_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  const locale = label("en", "zh");
  const agent = await request.post(api + "/studio/chat-agent", { headers });
  expect(agent.ok()).toBe(true);
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: (await agent.json()).id, title: "Archive opening hours",
  } });
  expect(created.status()).toBe(201);
  const threadId = (await created.json()).id;
  const runUrl = api + "/threads/" + threadId + "/runs";
  async function seed(input: string, web_query: string) {
    const accepted = await request.post(runUrl, { headers, data: { input, web_query } });
    expect(accepted.status()).toBe(202);
    const runId = (await accepted.json()).id as string;
    const detail = async () => {
      const response = await request.get(api + "/runs/" + runId, { headers });
      expect(response.ok()).toBe(true);
      return response.json() as Promise<{ status: string; events: ExecutionEvent[] }>;
    };
    await expect.poll(async () => (await detail()).status, { timeout: 30_000 }).toBe("completed");
    return { runId, events: (await detail()).events };
  }
  const caseId = "CA-" + randomUUID().slice(0, 8).toUpperCase();
  const privateNote = "My private reservation is P-442.";
  const selected = await seed("When does the reading room open? " + privateNote, "City Archives Saturday hours, visitor bulletin " + caseId);
  const other = await seed("Find the agent platform.", "Alcuin agent platform");
  const otherSource = "https://example.com/alcuin-agent-platform";
  expect(other.events.some(e => e.type === "citation.created" && e.payload.locator === otherSource)).toBe(true);

  await page.addInitScript(value => localStorage.setItem("alcuin-locale", value), locale);
  await page.goto("/studio?thread=" + threadId);
  const turn = page.locator(`.conversation-turn[data-run-id="${selected.runId}"]`);
  await expect(turn.locator(".markdown-answer")).toContainText(passage);
  const draft = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  const parked = "Keep this draft for the next visit.";
  await draft.fill(parked);
  const writes: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && /\/v1\/(?:threads|runs|artifacts)(?:\/|$)/.test(path)) writes.push(path);
  });
  const dialog = page.getByRole("dialog", { name: label("Save reply", "保存回复"), exact: true });
  const button = (name: string) => turn.getByRole("button", { name, exact: true });
  const more = button(label("More", "更多"));
  const save = button(label("Save reply", "保存回复"));
  async function choose(name: string) {
    const choice = dialog.getByRole("button", { name, exact: true });
    if (isMobile) await choice.tap();
    else await choice.press("Enter");
  }
  await more.focus();
  await page.keyboard.press("Enter");
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Word (.docx)", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(save).toBeFocused();
  await expect(draft).toHaveValue(parked);
  await page.keyboard.press("Enter");
  const url = runUrl + "/" + selected.runId + "/reply/download";
  const attempts: string[] = [];
  await page.route(url + "?**", async route => {
    const params = new URL(route.request().url()).searchParams;
    expect(route.request().method()).toBe("GET");
    expect(params.get("locale")).toBe(locale);
    attempts.push(params.get("format")!);
    if (attempts.length === 1) return route.fulfill({ status: 503, json: { detail: "Temporarily unavailable" } });
    return route.continue();
  });
  await choose("Word (.docx)");
  await expect(dialog.getByRole("alert")).toContainText(label("Couldn’t download this reply.", "回复下载失败。"));
  for (const format of ["docx", "md"] as const) {
    const pending = page.waitForEvent("download");
    if (format === "docx") await dialog.getByRole("button", { name: label("Retry download", "重试下载") }).press("Enter");
    else await choose("Markdown (.md)");
    const file = await pending;
    expect(file.suggestedFilename()).toMatch(new RegExp("\\." + format + "$"));
    const path = info.outputPath("saved-reply." + format);
    await file.saveAs(path);
    // Read Word's document XML and hyperlink relationships from the actual ZIP package.
    const content = format === "md" ? await readFile(path, "utf8") : execFileSync("uv", [
      "run", "--project", "apps/api", "python", "-c", [
        "import sys, zipfile, xml.etree.ElementTree as ET",
        "with zipfile.ZipFile(sys.argv[1]) as doc:",
        "    assert doc.testzip() is None",
        "    print(''.join(ET.fromstring(doc.read('word/document.xml')).itertext()))",
        "    print(doc.read('word/_rels/document.xml.rels').decode())",
      ].join("\n"), path,
    ], { encoding: "utf8" });
    expect(content).toContain(passage);
    expect(content).toContain(sourceTitle);
    expect(content).toContain(sourceUrl);
    for (const secret of [otherSource, privateNote, parked, selected.runId, other.runId, caseId, "[[cite:"]) {
      expect(content).not.toContain(secret);
    }
  }
  await page.keyboard.press("Escape");
  await expect(save).toBeFocused();
  await expect(draft).toHaveValue(parked);
  expect(attempts).toEqual(["docx", "docx", "md"]);
  expect(writes).toEqual([]);
});

test("a stopped reply downloads its actual partial text and leaving cancels a pending save", async ({ page, request, isMobile }, info) => {
  test.setTimeout(60_000);
  const label = (en: string, zh: string) => isMobile ? zh : en;
  await page.addInitScript(locale => {
    localStorage.setItem("alcuin-locale", locale);
  }, label("en", "zh"));
  await page.goto("/studio?thread=new");
  const gate = randomUUID();
  const created = page.waitForResponse(r => r.request().method() === "POST" && /\/threads\/[^/]+\/runs$/.test(r.url()));
  const input = page.getByRole("textbox", { name: label("Message input", "消息输入") });
  await input.fill("Search incidents and summarize [continuation-gate:" + gate + "]");
  await input.press("Enter");
  const run = await (await created).json();
  const turn = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  let partial = "";
  try {
    await expect(turn.locator(".assistant-output")).toContainText("I reviewed");
    await page.getByRole("button", { name: label("Stop generation", "停止生成"), exact: true }).click();
    const read = async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json());
    await expect.poll(async () => (await read()).status).toBe("cancelled");
    const stopped: { events: ExecutionEvent[] } = await read();
    partial = stopped.events.filter(e => e.type === "message.delta").map(e => e.payload.delta).join("");
    expect(partial).toContain("I reviewed");
  } finally {
    expect((await request.post("http://127.0.0.1:9412/_test/provider-gates/" + gate + "/release")).ok()).toBe(true);
  }
  // Create a real same-document history entry before opening the modal.
  await page.reload();
  const newChat = page.getByRole("button", { name: label("Start new chat", "新建对话"), exact: true });
  if (!await newChat.isVisible()) {
    await page.locator("header").getByRole("button", { name: label("Toggle sidebar", "切换侧栏") }).first().click();
  }
  await newChat.click();
  await expect(page).toHaveURL(/thread=new$/);
  await page.goBack();
  await expect(turn).toBeVisible();
  await turn.getByRole("button", { name: label("More", "更多"), exact: true }).click();
  await turn.getByRole("button", { name: label("Save reply", "保存回复"), exact: true }).click();
  const dialog = page.getByRole("dialog", { name: label("Save reply", "保存回复"), exact: true });
  await expect(dialog).toContainText(label("This file will be marked incomplete.", "文件将标记为「未完成」。"));
  const markdown = dialog.getByRole("button", { name: "Markdown (.md)", exact: true });
  const pending = page.waitForEvent("download");
  await markdown.click();
  const file = await pending;
  const path = info.outputPath("stopped-reply.md");
  await file.saveAs(path);
  const content = await readFile(path, "utf8");
  expect(content).toContain(partial);
  expect(content).toContain(label("Incomplete reply (run cancelled).", "回复不完整（运行已取消）。"));
  expect(content).not.toContain(gate);

  const url = api + "/threads/" + run.thread_id + "/runs/" + run.id + "/reply/download";
  // Keep the genuine server response pending until the next conversation has opened.
  let release!: () => void;
  const gateResponse = new Promise<void>(resolve => { release = resolve; });
  await page.route(url + "?**", async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await gateResponse;
    await route.fulfill({ response });
  });
  const issued = page.waitForRequest(req => req.url().startsWith(url));
  const lateDownloads: string[] = [];
  page.on("download", download => lateDownloads.push(download.suggestedFilename()));
  await markdown.click();
  const secondRequest = await issued;
  await expect(dialog.getByRole("status")).toHaveText(label("Preparing download…", "正在准备下载…"));
  const failed = page.waitForEvent("requestfailed", req => req === secondRequest);
  try {
    await page.goForward();
    await expect(page).toHaveURL(/thread=new$/);
    await expect(turn).toHaveCount(0);
    await expect(input).toBeVisible();
  } finally {
    release();
  }
  expect((await failed).failure()?.errorText).toMatch(/abort/i);
  expect(lateDownloads).toEqual([]);
});
