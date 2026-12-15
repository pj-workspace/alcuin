import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import type { TaskStep } from "../../packages/contracts/src/platform";
import { openVisit } from "./fixtures/archive-visit";

function reportControls(page: Page, zh: boolean) {
  const name = zh ? "导出结果" : "Export results";
  const dialog = page.getByRole("dialog", { name, exact: true });
  return {
    trigger: page.getByRole("button", { name, exact: true }),
    dialog,
    title: dialog.getByRole("textbox", { name: zh ? "文档标题" : "Document title" }),
    include: (step: TaskStep) => dialog.getByRole("checkbox", { name: step.title }),
    download: (format: string) => dialog.getByRole("button", {
      name: (zh ? "下载 " : "Download ") + format, exact: true,
    }),
  };
}

function selectedStep(step: TaskStep) {
  return { step_id: step.id, run_id: step.attempts[0].run_id };
}

function checkSources(content: string, zh: boolean) {
  expect(content).toContain(zh ? "上午十点" : "10 am");
  expect(content).toContain("City Archives visiting hours");
  expect(content).toContain("https://archive.example.org/visiting-hours");
  expect(content).not.toContain("[[cite:");
}

test("preview and download only the cited step without submitting the pending answer", async ({ page, request }, info) => {
  test.setTimeout(75_000);
  const zh = info.project.name === "mobile";
  const { waiting, question, read, replies, decisions, hoursPath, result, card, canvas } = await openVisit(request, page, zh);
  const [packing, hours, current] = waiting.plan.steps;
  const draft = zh ? "仅通知小林，预约号为 P-442。" : "Notify Lin only. Reservation P-442.";
  await card.getByRole("button", { name: zh ? "补充说明" : "Add details" }).click();
  const editor = card.getByRole("textbox");
  await editor.fill(draft);
  await result.click();
  const { trigger, dialog, title, include, download } = reportControls(page, zh);
  if (zh) await trigger.tap();
  else await trigger.press("Enter");
  await expect(title).toHaveValue(zh ? "任务结果" : "Task results");
  await expect(dialog.getByRole("radio", { name: "Word" })).toBeChecked();
  await expect(include(packing)).toBeChecked();
  await expect(include(hours)).toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: current.title, checked: true })).toHaveCount(0);
  const heading = zh ? "周六阅览室开放时间" : "Saturday reading room hours";
  await title.fill(heading);
  await include(packing).uncheck();
  await dialog.getByRole("radio", { name: "Markdown" }).check();
  await page.screenshot({ path: info.outputPath("choose.png"), scale: "css", animations: "disabled" });

  await dialog.getByRole("button", { name: zh ? /预览.*核对开放时间/ : /Preview.*Check visiting hours/ }).click();
  await expect(dialog).toContainText(zh ? "上午十点" : "10 am");
  await expect(dialog.getByRole("link", { name: /City Archives visiting hours/ })).toHaveAttribute("href", "https://archive.example.org/visiting-hours");
  await expect(dialog).not.toContainText("[[cite:");
  expect(replies).toContain(hoursPath);
  await expect(include(hours)).toBeChecked();
  await expect(include(packing)).not.toBeChecked();
  await page.screenshot({ path: info.outputPath("preview.png"), scale: "css", animations: "disabled" });

  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(`/tasks/${waiting.id}/result/download`));
  const pending = page.waitForEvent("download");
  await download("Markdown").click();
  expect((await sent).postDataJSON()).toEqual({
    title: heading, format: "md", locale: zh ? "zh" : "en", plan_id: waiting.plan.id, steps: [selectedStep(hours)],
  });
  const file = await pending;
  expect(file.suggestedFilename()).toBe(heading + ".md");
  const path = info.outputPath("hours.md");
  await file.saveAs(path);
  const content = await readFile(path, "utf8");
  checkSources(content, zh);
  expect(content).toContain(heading);
  expect(content).toContain((zh ? "## 第 2 步 · " : "## Step 2 · ") + hours.title);
  for (const omitted of [packing.title, zh ? "老街地图" : "Old street map", current.title, question.question,
    "P-442", waiting.id, hours.attempts[0].run_id!, hours.description]) {
    expect(content).not.toContain(omitted);
  }
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await canvas.getByRole("tab", { name: zh ? /计划/ : /Plan/ }).click();
  await expect(editor).toHaveValue(draft);
  expect(decisions).toEqual([]);
  expect((await read()).clarifications).toEqual(waiting.clarifications);
});

test("reject a stale selection, then export every completed reply in plan order to Word", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const { question, read, decisions, card } = await openVisit(request, page, zh);
  const answer = zh ? "只通知预约号为 A-813 的成员。" : "Notify only the member with reservation A-813.";
  await card.getByRole("button", { name: zh ? "补充说明" : "Add details" }).click();
  await card.getByRole("textbox").fill(answer);
  await card.getByRole("button", { name: zh ? "回答并继续" : "Answer and continue", exact: true }).click();
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  const task = await read();
  await page.reload();
  await page.getByRole("button", { name: zh ? "查看任务结果" : "View task result", exact: true }).click();
  const { trigger, dialog, title, include, download } = reportControls(page, zh);
  await trigger.click();
  for (const step of task.plan.steps) await expect(include(step)).toBeChecked();
  const heading = zh ? "市档案馆周六行程" : "Saturday at the City Archives";
  await title.fill(heading);
  const endpoint = `/v1/tasks/${task.id}/result/download`;
  const downloads: string[] = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  // Simulate stale run references without introducing unknown or duplicate IDs.
  await page.route("**" + endpoint, async route => {
    const data = route.request().postDataJSON() as { steps: { run_id: string }[] };
    const [first, second] = data.steps;
    [first.run_id, second.run_id] = [second.run_id, first.run_id];
    await route.continue({ postData: JSON.stringify(data) });
  }, { times: 1 });
  const rejected = page.waitForResponse(res => res.url().endsWith(endpoint) && res.request().method() === "POST");
  await download("Word").click();
  expect((await rejected).status()).toBe(409);
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect(downloads).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await title.fill(heading);
  const pending = page.waitForEvent("download");
  const sent = page.waitForRequest(req => req.method() === "POST" && req.url().endsWith(endpoint));
  await download("Word").click();
  expect((await sent).postDataJSON()).toEqual({
    title: heading, format: "docx", locale: zh ? "zh" : "en", plan_id: task.plan.id, steps: task.plan.steps.map(selectedStep),
  });
  const file = await pending;
  expect(file.suggestedFilename()).toBe(heading + ".docx");
  const path = info.outputPath("visit.docx");
  await file.saveAs(path);
  const content = execFileSync("uv", ["run", "--project", "apps/api", "python", "-c", [
    "import sys, zipfile, xml.etree.ElementTree as ET",
    "with zipfile.ZipFile(sys.argv[1]) as doc:",
    "    assert doc.testzip() is None",
    "    print(''.join(ET.fromstring(doc.read('word/document.xml')).itertext()))",
    "    print(doc.read('word/_rels/document.xml.rels').decode())",
  ].join("\n"), path], { encoding: "utf8" });
  checkSources(content, zh);
  expect(content).toContain(heading);
  const bodies = zh ? ["老街地图", "上午十点", "已记下通知对象"] : ["Old street map", "10 am", "I’ve noted who should receive the notice"];
  let previous = -1;
  for (const [index, step] of task.plan.steps.entries()) {
    expect(content.indexOf(step.title)).toBeGreaterThan(previous);
    previous = content.indexOf(bodies[index]);
    expect(previous).toBeGreaterThan(content.indexOf(step.title));
    expect(content).not.toContain(step.attempts[0].run_id!);
  }
  for (const secret of ["A-813", question.question, task.id, task.thread_id]) expect(content).not.toContain(secret);
  expect(downloads).toEqual([file.suggestedFilename()]);
  expect(decisions).toEqual([`/v1/runs/${question.run_id}/inputs/${question.id}`]);
});

test("newly completed steps never enter an open selection until checked", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const { waiting, question, result, decisions } = await openVisit(request, page, zh);
  const [packing, hours, pending] = waiting.plan.steps;
  const { trigger, dialog, title, include, download } = reportControls(page, zh);
  await result.click();
  await trigger.click();
  await title.fill("Saturday");
  await include(packing).uncheck();
  await expect(include(pending)).toHaveCount(0);
  // The answer comes from a second client while the person is preparing a file.
  const input = await request.post(`http://localhost:8100/v1/runs/${question.run_id}/inputs/${question.id}`, {
    headers: { "X-Alcuin-Workspace": "ws_demo" }, data: { answer: question.options[0] },
  });
  expect(input.ok()).toBe(true);
  await expect(include(pending)).toBeVisible({ timeout: 20_000 });
  await expect(include(pending)).not.toBeChecked();
  await expect(include(hours)).toBeChecked();
  await expect(include(packing)).not.toBeChecked();
  await expect(title).toHaveValue("Saturday");
  await dialog.getByRole("button", { name: zh ? "全选" : "Select all", exact: true }).click();
  await expect(include(pending)).toBeChecked();
  await dialog.getByRole("button", { name: zh ? "取消全选" : "Deselect all", exact: true }).click();
  await expect(download("Word")).toBeDisabled();
  expect(decisions).toEqual([]);
});

test("closing a slow download cancels it, even if another export is opened", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const { result, waiting, decisions } = await openVisit(request, page, zh);
  const { trigger, title, dialog, download } = reportControls(page, zh);
  const files: string[] = [];
  page.on("download", file => files.push(file.suggestedFilename()));
  await result.click();
  await trigger.click();
  await title.fill("https://example.test/");
  await expect(download("Word")).toBeDisabled();
  await title.fill("Saturday");
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const path = `/tasks/${waiting.id}/result/download`;
  const sent = page.waitForRequest(req => req.url().endsWith(path));
  await page.route("**" + path, async route => {
    const response = await route.fetch();
    await gate;
    await route.fulfill({ response }).catch(() => {});
  }, { times: 1 });
  const failed = page.waitForEvent("requestfailed", req => req.url().endsWith(path));
  await download("Word").click();
  await sent;
  try {
    await dialog.getByRole("button", { name: zh ? "关闭" : "Close", exact: true }).click();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await title.fill("Second choice");
  } finally { release(); }
  await failed;
  const finished = page.waitForEvent("download");
  await download("Word").click();
  await finished;
  expect(files).toEqual(["Second choice.docx"]);
  expect(decisions).toEqual([]);
});
