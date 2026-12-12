import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { Task, TaskReportReceipt } from "../../packages/contracts/src/platform";

async function prepareHandover(request: APIRequestContext, zh: boolean) {
  const api = "http://localhost:8100/v1";
  const headers = { "X-Alcuin-Workspace": "ws_demo" };
  const goal = zh ? "导出交接报告" : "Export a handover report";
  const answer = zh ? "仅供夜班负责人阅读" : "Night shift leads only";
  const note = zh ? "等待现场确认后再改" : "Wait for onsite confirmation";
  async function post(path: string, data: unknown) {
    const response = await request.post(api + path, { headers, data });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  const thread = await post("/threads", { agent_id: "agt_operations", title: goal, context: {} });
  const created: Task = await post(`/threads/${thread.id}/tasks`, {
    goal, steps: [
      { title: zh ? "确认读者" : "Identify readers",
        description: zh ? "先问我报告给谁看" : "Ask my audience before drafting." },
      // The fixture's denial reply mentions INC-104. INC-106 exists only in the tool request.
      { title: zh ? "更新交接记录" : "Update the handover",
        description: zh ? "将 INC-106 更新为监控中。" : "Update INC-106 to monitoring." },
    ],
  });
  async function read(): Promise<Task> {
    const response = await request.get(`${api}/tasks/${created.id}`, { headers });
    expect(response.ok()).toBe(true);
    return response.json();
  }
  await post(`/tasks/${created.id}/commands`, {
    command: "start", expected_revision: created.revision, idempotency_key: "start",
  });
  await expect.poll(async () => (await read()).status, { timeout: 20_000 }).toBe("waiting_for_user");
  const input = (await read()).clarifications?.[0];
  if (!input) throw new Error("Missing audience question");
  await post(`/runs/${input.run_id}/inputs/${input.id}`, { answer });
  await expect.poll(async () => (await read()).approvals?.[0]?.state, { timeout: 20_000 }).toBe("pending");
  const action = (await read()).approvals?.[0];
  if (!action) throw new Error("Missing handover approval");
  expect(action.arguments).toMatchObject({ ticket_id: "INC-106", status: "monitoring" });
  await post(`/runs/${action.run_id}/approvals/${action.id}`, { decision: "denied", note });
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  return { task: await read(), read, answer, note, question: input.question };
}

function wordText(path: string) {
  return execFileSync("uv", ["run", "--project", "apps/api", "python", "-c", [
    "import sys, zipfile, xml.etree.ElementTree as ET",
    "with zipfile.ZipFile(sys.argv[1]) as doc:",
    "    assert doc.testzip() is None",
    "    print(''.join(ET.fromstring(doc.read('word/document.xml')).itertext()))",
  ].join("\n"), path], { encoding: "utf8" });
}

for (const format of ["md", "docx"] as const) {
  const markdown = format === "md";
  const label = markdown ? "Markdown" : "Word";
  test(`${label} includes only the opted-in ${markdown ? "answer" : "decision"} and forgets it on close`, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    const zh = info.project.name === "mobile";
    const { task, read, answer, note, question } = await prepareHandover(request, zh);
    const path = `/v1/tasks/${task.id}/result`;
    const reads: string[] = [];
    const writes: string[] = [];
    page.on("request", req => {
      const url = new URL(req.url());
      if (req.method() === "GET" && url.pathname === path + "/receipts") reads.push(url.search);
      if (url.pathname.startsWith("/v1/") && !["GET", "HEAD", "OPTIONS"].includes(req.method())) {
        writes.push(req.method() + " " + url.pathname);
      }
    });
    await page.addInitScript(mobile => {
      localStorage.setItem("alcuin-locale", mobile ? "zh" : "en");
      localStorage.setItem("alcuin-theme", mobile ? "light" : "dark");
    }, zh);
    if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
    const activate = (control: Locator) => zh ? control.tap() : control.click();
    await page.goto(`/studio?thread=${task.thread_id}`);
    await activate(page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true }));
    const name = zh ? "导出结果" : "Export results";
    const trigger = page.getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name, exact: true });
    const disclosure = dialog.locator("[data-report-receipts]");
    const rows = dialog.locator("[data-report-receipt]");
    const checkbox = (record: TaskReportReceipt) => dialog.locator(`[data-report-receipt="${record.key}"]`).getByRole("checkbox");
    const steps = task.plan.steps.map(step => ({ step_id: step.id, run_id: step.attempts[0].run_id }));
    async function download(filename: string, key?: string) {
      const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(path + "/download"));
      const pending = page.waitForEvent("download");
      await activate(dialog.getByRole("button", { name: (zh ? "下载 " : "Download ") + label, exact: true }));
      expect((await sent).postDataJSON()).toEqual({
        title: zh ? "任务结果" : "Task results", format, locale: zh ? "zh" : "en", plan_id: task.plan.id,
        steps, ...(key ? { receipt_keys: [key] } : {}),
      });
      const file = await pending;
      expect(file.suggestedFilename()).toMatch(new RegExp("\\." + format + "$"));
      const target = info.outputPath(filename + "." + format);
      await file.saveAs(target);
      return markdown ? readFile(target, "utf8") : wordText(target);
    }

    await activate(trigger);
    await dialog.getByRole("radio", { name: label }).check();
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(rows).toHaveCount(0);
    const heading = zh ? "回答与决定" : "Answers and decisions";
    const plain = await download("default");
    for (const text of [heading, answer, note, question, "ticket_id", "INC-106"]) expect(plain).not.toContain(text);
    expect(reads).toEqual([]);

    const response = page.waitForResponse(res => res.request().method() === "GET" &&
      new URL(res.url()).pathname === path + "/receipts");
    await activate(disclosure);
    const records: TaskReportReceipt[] = await (await response).json();
    expect(reads).toEqual(["?plan_id=" + encodeURIComponent(task.plan.id) + "&locale=" + (zh ? "zh" : "en")]);
    expect(records).toHaveLength(2);
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ ...steps[0], status: "answered", answer }),
      expect.objectContaining({ ...steps[1], status: "denied", answer: null }),
    ]));
    await expect(rows).toHaveCount(2);
    expect(JSON.stringify(records)).not.toContain(note);
    expect(JSON.stringify(records)).not.toContain("INC-106");
    const [questionRecord, decision] = records;
    await expect(checkbox(questionRecord)).not.toBeChecked();
    await expect(checkbox(decision)).not.toBeChecked();
    const chosen = markdown ? questionRecord : decision;
    const omitted = markdown ? decision : questionRecord;
    const associated = task.plan.steps[markdown ? 1 : 0];
    const stepBox = dialog.locator("li").getByRole("checkbox", { name: associated.title });
    await activate(checkbox(chosen));
    await activate(checkbox(omitted));
    await stepBox.uncheck();
    await stepBox.check();
    await expect(checkbox(omitted)).not.toBeChecked();
    await expect(checkbox(chosen)).toBeChecked();
    await checkbox(chosen).scrollIntoViewIfNeeded();
    expect(await rows.evaluateAll(items => items.every(item => item.scrollWidth <= item.clientWidth))).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath("selection.png"), scale: "css", animations: "disabled" });

    const key = chosen.key;
    const content = await download("selected", key);
    const [body, appendix] = content.split(heading);
    expect(body).toContain(associated.title);
    expect(body).not.toContain(answer);
    expect(appendix).toContain(task.plan.steps[markdown ? 0 : 1].title);
    expect(appendix).not.toContain(associated.title);
    expect(appendix).toContain(markdown ? answer : decision.prompt);
    expect(appendix.replace(/\\([.!?])/g, "$1")).toContain(markdown ? question : zh ? "已拒绝" : "Denied");
    for (const text of [note, "ticket_id", "INC-106", key, task.id]) expect(content).not.toContain(text);
    if (!markdown) {
      expect(content).not.toContain(question);
      expect(content).not.toContain(answer);
    }

    await activate(dialog.getByRole("button", { name: zh ? "关闭" : "Close", exact: true }));
    await expect(dialog).toBeHidden();
    await activate(trigger);
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await activate(disclosure);
    await expect(rows).toHaveCount(2);
    await expect(rows.getByRole("checkbox", { checked: true })).toHaveCount(0);
    expect(writes).toEqual(Array(2).fill("POST " + path + "/download"));
    expect((await read()).revision).toBe(task.revision);
  });
}

test("a failed preview is retriable and a stale download requires a fresh selection", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const { task, answer, read } = await prepareHandover(request, false);
  const path = `/v1/tasks/${task.id}/result`;
  const downloads: string[] = [];
  page.on("download", download => downloads.push(download.suggestedFilename()));
  let previews = 0;
  await page.route("**" + path + "/receipts?*", route => {
    if (route.request().method() !== "GET") return route.continue();
    if (++previews === 1) return route.fulfill({ status: 503, json: { detail: "Unavailable" } });
    return route.continue();
  });
  let submissions = 0;
  await page.route("**" + path + "/download", route => {
    if (route.request().method() !== "POST") return route.continue();
    const sent = route.request().postDataJSON();
    expect(sent.receipt_keys).toHaveLength(1);
    // The real API rejects a key that no longer matches the reviewed record.
    if (++submissions === 1) return route.continue({ postData: JSON.stringify({ ...sent, receipt_keys: ["0".repeat(64)] }) });
    return route.continue();
  });
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto(`/studio?thread=${task.thread_id}&task=${task.id}`);
  await page.getByRole("button", { name: "Export results", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Export results" });
  const open = dialog.getByRole("button", { name: "Answers and decisions", exact: true });
  const submit = dialog.getByRole("button", { name: "Download Word", exact: true });
  const selected = dialog.locator("[data-report-receipt]").filter({ hasText: answer }).getByRole("checkbox");
  await open.click();
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t load records");
  await expect(submit).toBeEnabled();
  await dialog.getByRole("button", { name: "Retry", exact: true }).click();
  await selected.check();
  await selected.press("Escape");
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(open).toBeFocused();
  await submit.click();
  await expect(dialog.getByRole("alert")).toContainText("Records cleared");
  expect(downloads).toEqual([]);
  await open.click();
  await expect(selected).not.toBeChecked();
  expect(previews).toBe(3);
  await selected.check();
  const saved = page.waitForEvent("download");
  await submit.click();
  const target = info.outputPath("reviewed.docx");
  await (await saved).saveAs(target);
  expect(wordText(target)).toContain(answer);
  expect(downloads).toHaveLength(1);
  expect(submissions).toBe(2);
  expect((await read()).revision).toBe(task.revision);
});
