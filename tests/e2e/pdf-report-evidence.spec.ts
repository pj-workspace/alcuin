import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { ArtifactResource, ExecutionEvent } from "@alcuin/contracts";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("a reopened Canvas report links to the selected occurrence on PDF page three and exports it", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const quote = zh ? "服务台另备一份查阅副本。" : "A second copy is available.";
  const preceding = zh ? "周五下午开放地方志阅览室。" : "The archive opens on Friday.";
  const filename = zh ? "市档案馆查阅须知.pdf" : "archive.pdf";
  const question = zh ? "根据所选段落生成档案查阅报告，标明来源。" : "Prepare an archive access report from the selected passage and cite its source.";
  const title = zh ? "档案查阅报告" : "Archive access report";
  execFileSync("uv", ["run", "--project", "apps/api", "python", "tests/e2e/fixtures/write_quote_documents.py", info.outputDir, preceding, quote, ...(zh ? ["--chinese-report"] : [])]);
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title, context: {} } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const runUrl = api + "/threads/" + id + "/runs";
  await page.addInitScript(locale => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", locale === "zh" ? "dark" : "light");
  }, zh ? "zh" : "en");
  await page.emulateMedia({ reducedMotion: zh ? "reduce" : "no-preference" });
  await page.goto("/studio?thread=" + id);
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const send = page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true });
  await page.getByRole("button", { name: zh ? "添加内容与工具" : "Add content and tools", exact: true }).click();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: zh ? "添加文件" : "Attach files", exact: true }).click();
  await (await chooser).setFiles(info.outputPath(filename));
  await draft.fill(zh ? "请阅读这份档案馆安排。" : "Please read this archive schedule.");
  const nextRun = () => page.waitForResponse(r => r.url() === runUrl && r.request().method() === "POST" && r.status() === 202);
  const originalRequest = nextRun();
  await send.click();
  const originalResponse = await originalRequest;
  const [attachmentId] = originalResponse.request().postDataJSON().attachment_ids;
  expect(attachmentId).toBeTruthy();
  const original = await originalResponse.json();
  const runStatus = async (runId: string) => (await (await request.get(api + "/runs/" + runId, { headers })).json()).status;
  await expect.poll(() => runStatus(original.id), { timeout: 20_000 }).toBe("completed");

  await draft.fill(question);
  await page.locator(".user-message").getByRole("button", { name: (zh ? "预览 " : "Preview ") + filename, exact: true }).click();
  const reader = page.getByRole("dialog", { name: filename, exact: true });
  const copies = reader.getByRole("radio", { name: quote, exact: true });
  await expect(copies).toHaveCount(2);
  const previewed = page.waitForResponse(r => r.url().endsWith("/passage-preview") && r.status() === 200);
  await copies.last().click();
  const snapshot = await (await previewed).json();
  expect(snapshot).toMatchObject({ attachment_id: attachmentId, match: quote, page_start: 3, page_end: 3, source_message_id: original.input_message_id });
  expect(snapshot.before.trimEnd().endsWith(preceding)).toBe(true);
  await expect(copies.last()).toBeChecked();
  await page.screenshot({ path: info.outputPath("pdf-selected-occurrence.png"), scale: "css", animations: "disabled" });
  await reader.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt", exact: true }).click();
  await expect(page.getByTestId("composer-passage-reference")).toContainText(zh ? "第 3 页" : "Page 3");
  const reportRequest = nextRun();
  await send.click();
  const response = await reportRequest;
  expect(response.request().postDataJSON().passage_reference).toEqual({ attachment_id: attachmentId, start: snapshot.start, end: snapshot.end });
  const reportRun = await response.json();
  await expect.poll(() => runStatus(reportRun.id), { timeout: 20_000 }).toBe("completed");
  const events: ExecutionEvent[] = (await (await request.get(api + "/runs/" + reportRun.id, { headers })).json()).events;
  const source = events.find(e => e.type === "citation.created" && (e.payload.metadata as { kind?: string })?.kind === "attachment");
  expect(source?.payload).toMatchObject({ citation_id: expect.stringMatching(/^s[1-9]\d*$/), snippet: quote });
  const marker = "[[cite:" + source!.payload.citation_id + "]]";
  expect(events.some(e => e.type === "artifact.updated")).toBe(true);
  const artifacts: ArtifactResource[] = await (await request.get(api + "/threads/" + id + "/artifacts", { headers })).json();
  const report = artifacts.find(a => a.source_run_id === reportRun.id && a.title === title);
  expect(report?.content).toContain(marker);

  const finishedTurn = page.locator(`.conversation-turn[data-run-id="${reportRun.id}"] .agent-turn`);
  const openReport = finishedTurn.getByRole("button", { name: new RegExp(title) });
  if (zh) {
    await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#mobile-canvas-tab")).toHaveAccessibleName("画布");
  }
  await expect(openReport).toBeVisible();
  const sourceList = finishedTurn.locator(".citation-sources");
  await expect(sourceList).toBeVisible();
  const reportBox = await openReport.boundingBox();
  const sourcesBox = await sourceList.boundingBox();
  expect(await openReport.evaluate((button: HTMLButtonElement) => button.offsetHeight)).toBeGreaterThanOrEqual(44);
  expect(reportBox!.y + reportBox!.height).toBeLessThanOrEqual(sourcesBox!.y + 1);
  await openReport.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("report-ready-in-chat.png"), scale: "css", animations: "disabled" });
  await openReport.click();
  if (zh) await expect(page.locator("#mobile-canvas-tab")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("#artifact-resource-surface")).toHaveAttribute("data-artifact-id", report!.id);
  await expect(page.locator(".artifact-document")).toContainText(quote);

  await page.reload();
  if (zh) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(openReport).toBeVisible();
  await expect(page.locator(".studio-layout")).toHaveClass(/canvas-closed/);
  await openReport.click();
  const document = page.locator(".artifact-document");
  await expect(document).toContainText(quote);
  const citation = document.locator(".citation-inline").first();
  await expect(citation).toBeVisible();
  await page.screenshot({ path: info.outputPath("reopened-report.png"), scale: "css", animations: "disabled" });
  const departureTop = await citation.evaluate(el => el.getBoundingClientRect().top);
  await citation.click();
  const preview = page.locator(".citation-preview");
  await expect(preview).toContainText(filename);
  await expect(preview).toContainText(zh ? "对话文件" : "Conversation file");
  const located = page.waitForResponse(r => r.url().endsWith("/citation-passage") && r.status() === 200);
  await expect(preview).toContainText(zh ? "所选段落" : "Selected passage");
  await expect(preview.getByRole("button", { name: zh ? "查看引用记录" : "View citation record" })).toBeVisible();
  const launch = preview.getByRole("button", { name: zh ? "阅读原文" : "Read in document", exact: true });
  await launch.click();
  const passage = await located;
  expect(passage.request().postDataJSON()).toEqual({ run_id: reportRun.id, event_id: source!.id });
  const evidence = page.getByRole("dialog", { name: filename, exact: true });
  await expect(evidence).toContainText(zh ? "第 3 页" : "Page 3");
  const highlighted = evidence.locator("mark");
  await expect(highlighted).toHaveText(quote);
  await expect(highlighted).toBeInViewport({ ratio: 1 });
  expect(await highlighted.evaluate(el => getComputedStyle(el).animationName)).toBe(zh ? "none" : "citation-passage-in");
  const back = evidence.getByRole("button", { name: zh ? "返回" : "Back", exact: true });
  await expect(back).toBeFocused();
  // The page-three sentence immediately precedes only the selected occurrence.
  const beforeMark = await highlighted.evaluate(el => el.previousSibling?.textContent?.trimEnd());
  expect(beforeMark?.endsWith(preceding)).toBe(true);
  await page.screenshot({ path: info.outputPath("report-source-page-three.png"), scale: "css", animations: "disabled" });
  await back.click();
  await expect(evidence).toBeHidden();
  await expect(launch).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(preview).toBeHidden();
  await expect(citation).toBeFocused();
  await expect.poll(() => citation.evaluate((el, top) => Math.abs(el.getBoundingClientRect().top - top), departureTop)).toBeLessThan(3);

  for (const [format, label] of [["docx", "Word"], ["md", "Markdown"]] as const) {
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: (zh ? "下载 " : "Download ") + label, exact: true }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(new RegExp("\\." + format + "$"));
    const path = info.outputPath("report." + format);
    await file.saveAs(path);
    const exported = format === "md" ? await readFile(path, "utf8") : execFileSync("uv", [
      "run", "--project", "apps/api", "python", "-c",
      "from docx import Document; import sys; print('\\n'.join(p.text for p in Document(sys.argv[1]).paragraphs))", path,
    ], { encoding: "utf8" });
    expect(exported).toContain(filename);
    expect(exported).toMatch(/(?:p\.\s*3|page\s+3|第\s*3\s*页)/i);
    expect(exported.split(quote).length).toBeGreaterThanOrEqual(3);
    expect(exported).not.toMatch(/\[\[cite:|attachment:\/\//);
    expect(exported).not.toContain(attachmentId);
  }
});
