import { createHash, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { ArtifactResource, Run, Thread } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
function visitorNotice(zh: boolean, longDocument = false) {
  const title = zh ? "市档案馆来访须知" : "City Archives visitor notice";
  const heading = zh ? "阅览室开放安排 🗂️" : "Reading room hours 🗂️";
  const passage = zh ? "档案馆将于周五开放。" : "The archive opens on Friday.";
  const arrival = zh ? "首次来访请在一楼服务台登记。" : "First-time visitors should check in at the ground-floor desk.";
  const closing = zh ? "离开阅览室前，请将资料交还工作人员。" : "Please return all materials to the desk before leaving.";
  const replacement = zh ? "访客可于周五到档案馆查阅资料。" : "Visitors can enter the archive on Friday.";
  const readingNotes = zh ? [
    "来访前请记下希望查阅的年份和主题，馆员会据此协助查找目录。",
    "如已在目录中找到档案，请带上题名和档号。记录不全也可以到服务台咨询。",
    "大件行李可存放在入口处的寄存柜，请随身保管贵重物品。",
    "阅览桌上可以使用铅笔和笔记本，饮用水请放在阅览室外。",
    "翻阅散页时请保持原有顺序。较大的图纸可以请馆员协助展开。",
    "如需复制资料，请记下页码并向服务台登记。",
    "无障碍入口位于一楼东侧，可从大厅直接到达阅览室。",
    "团体来访请提前联系服务台，以便安排阅览座位。",
  ] : [
    "Before visiting, note the years and subjects you want to explore so a librarian can help narrow the catalogue search.",
    "If you have found a record in the catalogue, bring its title and reference number to the desk.",
    "Lockers are available at the entrance for larger bags. Keep valuables with you.",
    "Pencils and notebooks are welcome at the reading tables. Please keep drinks outside.",
    "Keep loose sheets in their original order and ask a librarian for help unfolding large maps.",
    "For a copy, note the page numbers and register your request at the desk.",
    "The step-free entrance on the east side of the building leads directly to the reading room.",
    "Groups can contact the desk in advance to arrange seating together.",
  ];
  const sections = longDocument
    ? [replacement, passage, ...readingNotes, arrival, closing, passage]
    : [passage, arrival, passage, closing];
  const content = ["# " + heading, ...sections].join("\n\n");
  const start = content.lastIndexOf(passage);
  return { title, heading, passage, arrival, closing, content, sections, start, selection: { start, end: start + passage.length },
    instruction: zh ? "请从访客的角度改写这句话，保留开放时间。" : "Rewrite this sentence from the visitor’s perspective and keep the opening day.",
    replacement,
    extra: zh ? "团体来访请提前预约。" : "Groups should book in advance.",
  };
}

async function seedDocument(request: APIRequestContext, notice: ReturnType<typeof visitorNotice>) {
  const created = await request.post(api + "/threads", { headers, data: {
    agent_id: "agt_operations", title: notice.title + " · " + randomUUID().slice(0, 8), context: {},
  } });
  expect(created.status()).toBe(201);
  const thread = await created.json() as Thread;
  const runURL = api + "/threads/" + thread.id + "/runs";
  const seeded = await request.post(runURL, { headers, data: { input: notice.title === "市档案馆来访须知" ? "请起草一份市档案馆来访须知。" : "Draft a visitor notice for the City Archives." } });
  expect(seeded.status()).toBe(202);
  const run = await seeded.json() as Run;
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json()).status,
    { timeout: 20_000 }).toBe("completed");
  const artifacts = await request.get(api + "/threads/" + thread.id + "/artifacts", { headers });
  expect(artifacts.ok()).toBe(true);
  const [artifact] = await artifacts.json() as ArtifactResource[];
  const resourceURL = api + "/artifacts/" + artifact.id;
  const changed = await request.patch(resourceURL, { headers, data: { expected_version: artifact.version, title: notice.title, content: notice.content } });
  expect(changed.ok()).toBe(true);
  return { thread, source: await changed.json() as ArtifactResource, runURL, resourceURL };
}

async function openSavedDocument(page: Page, title: string, mobile: boolean) {
  const tab = page.getByRole("tab", { name: title, exact: true, includeHidden: true });
  await expect(tab).toHaveCount(1);
  if (mobile) await page.locator("#mobile-canvas-tab").click();
  else {
    const canvas = page.locator("#studio-canvas-panel");
    await expect(async () => {
      if (await canvas.getAttribute("aria-hidden") !== "false") {
        const open = page.getByRole("button", { name: "Open canvas", exact: true });
        if (await open.isVisible()) await open.click({ timeout: 500 });
      }
      await expect(canvas).toHaveAttribute("aria-hidden", "false", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
  }
  await page.locator("#canvas-tab-artifact").click();
  await tab.click();
}


for (const conflict of [false, true]) {
  test(conflict ? "a concurrent edit prevents a reviewed rewrite overwriting a newer document" : "an explicitly reviewed passage rewrite updates only the selected occurrence", async ({ page, request }, info) => {
    test.setTimeout(60_000);
    const zh = info.project.name === "mobile";
    const notice = visitorNotice(zh, !conflict);
    const smallEdit = conflict && zh;
    const { passage, content, start, selection } = notice;
    const replacement = smallEdit ? "档案馆将于周六开放。" : notice.replacement;
    const instruction = smallEdit ? "请将开放日改为周六。" : notice.instruction;
    const { thread, source, runURL, resourceURL } = await seedDocument(request, notice);
    const readArtifact = async () => {
      const res = await request.get(resourceURL, { headers });
      expect(res.ok()).toBe(true);
      return res.json() as Promise<ArtifactResource>;
    };
    await page.addInitScript(({ locale, theme }) => {
      localStorage.setItem("alcuin-locale", locale);
      localStorage.setItem("alcuin-theme", theme);
    }, { locale: zh ? "zh" : "en", theme: conflict ? "dark" : "light" });
    await page.emulateMedia({ reducedMotion: (conflict || zh) ? "reduce" : "no-preference" });
    await page.goto("/studio?thread=" + thread.id);
    await expect(page.locator("html")).toHaveAttribute("data-theme", conflict ? "dark" : "light");
    await openSavedDocument(page, source.title, zh);
    await page.getByRole("button", { name: zh ? "改写选段" : "Rewrite passage", exact: true }).click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("radio", { name: passage, exact: true }).nth(1).check();
    if (!conflict) {
      await expect(picker).toHaveCSS("opacity", "1");
      await page.screenshot({ path: info.outputPath("select-rewrite-passage.png") });
    }
    await picker.getByRole("button", { name: zh ? "继续到对话" : "Continue in chat", exact: true }).click();
    await expect(page.getByTestId("composer-artifact-reference")).toContainText(passage);
    const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
    await expect(input).toBeFocused();
    await input.fill(instruction);
    if (!conflict) {
      const stored = await page.evaluate(text => Object.values(sessionStorage).find(value => {
        try { return JSON.parse(value).text === text; } catch { return false; }
      }), instruction);
      expect(stored).toBeDefined();
      expect(JSON.parse(stored!).sources).toEqual([{
        kind: "artifact", name: source.title, artifact_id: source.id, version: source.version, selection,
      }]);
      expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(passage);
      await page.reload();
      await expect(input).toHaveValue(instruction);
      await expect(page.getByTestId("composer-artifact-reference")).toContainText(passage);
    }
    const accepted = page.waitForResponse(res => res.url() === runURL && res.status() === 202);
    await page.locator(".composer .send-button").click();
    const response = await accepted;
    const payload = response.request().postDataJSON();
    expect(payload.artifact_references).toEqual([{ artifact_id: source.id, expected_version: source.version, selection }]);
    expect(JSON.stringify(payload)).not.toContain(passage);
    const run = await response.json() as Run;
    const receiptURL = api + "/runs/" + run.id + "/rewrite-receipt";
    const readReceipt = async () => {
      const result = await request.get(receiptURL, { headers });
      expect(result.ok()).toBe(true);
      return result.json();
    };
    expect(await readReceipt()).toBeNull();
    const turn = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(instruction, { exact: true }) });
    const snapshotButton = turn.getByTestId("message-artifact-reference");
    const inspectSnapshot = async () => {
      await snapshotButton.click();
      const dialog = page.getByRole("dialog", { name: source.title, exact: true });
      await expect(dialog.locator("mark")).toHaveText(passage);
      expect(await dialog.locator("pre").textContent()).toBe(content);
      expect(await dialog.locator("mark").evaluate(el => {
        const range = document.createRange();
        range.setStart(el.closest("pre")!, 0);
        range.setEndBefore(el);
        return range.toString().length;
      })).toBe(start);
      await page.keyboard.press("Escape");
      await expect(snapshotButton).toBeFocused();
    };
    await inspectSnapshot();
    const reviewAction = { name: zh ? "审阅修改" : "Review change", exact: true };
    await turn.getByRole("button", reviewAction).click();
    const review = page.getByRole("dialog", reviewAction);
    if (smallEdit) {
      const removed = review.locator("del");
      const inserted = review.locator("ins");
      await expect(removed).toHaveText("五");
      await expect(inserted).toHaveText("六");
      await expect(removed).toBeVisible();
      await expect(inserted).toBeVisible();
      await expect(review.locator("section pre")).toHaveText([passage, replacement]);
    } else {
      await expect(review.getByText(passage, { exact: true })).toBeVisible();
      await expect(review.getByText(replacement, { exact: true })).toBeVisible();
    }
    expect(await readArtifact()).toMatchObject({ version: source.version, content });
    const apply = review.getByRole("button", { name: zh ? "应用修改" : "Apply change", exact: true });
    if (zh) {
      await expect(apply).toBeInViewport({ ratio: 1 });
      expect((await apply.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await expect(review).toHaveCSS("opacity", "1");
    await page.screenshot({ path: info.outputPath(smallEdit ? "review-opening-day-change.png" : "review-passage-rewrite.png"), scale: "css" });
    const animation = await review.evaluate(el => getComputedStyle(el).animationName);
    if (conflict || zh) expect(animation).toBe("none");
    else expect(animation).not.toBe("none");
    const concurrent = content + "\n\n" + notice.extra;
    if (conflict) {
      const updated = await request.patch(resourceURL, { headers, data: { expected_version: source.version, title: source.title, content: concurrent } });
      expect(updated.ok()).toBe(true);
    }
    const applied = page.waitForResponse(res => res.url() === api + "/runs/" + run.id + "/apply-rewrite" && res.request().method() === "POST");
    await apply.click();
    const application = await applied;
    expect(application.request().postData() ?? "").not.toContain(passage);
    expect(application.request().postData() ?? "").not.toContain(replacement);
    expect(application.status()).toBe(conflict ? 409 : 200);
    const receipt = await readReceipt();
    if (conflict) expect(receipt).toBeNull();
    else expect(receipt).toMatchObject({ artifact_id: source.id, applied_version: source.version + 1 });
    const expectedContent = conflict ? concurrent : content.slice(0, start) + replacement + content.slice(selection.end);
    expect(await readArtifact()).toMatchObject({ version: source.version + 1, content: expectedContent });
    const verifyCanvas = async () => {
      const live = page.locator(".artifact-document .markdown-artifact");
      await expect(live.getByRole("heading", { name: notice.heading, exact: true })).toBeVisible();
      const paragraphs = [...notice.sections];
      if (!conflict) paragraphs[paragraphs.length - 1] = replacement;
      if (conflict) paragraphs.push(notice.extra);
      await expect(live.locator("p")).toHaveText(paragraphs);
    };
    const appliedAction = turn.getByRole("button", { name: zh ? "查看已应用的修改" : "View applied change", exact: true });
    async function returnToComparison() {
      const back = page.getByRole("button", { name: zh ? "返回修改对照" : "Back to comparison", exact: true });
      await expect(back).toBeInViewport({ ratio: 1 });
      await back.click();
      await expect(review).toBeVisible();
      await expect.poll(() => review.evaluate(dialog => dialog.contains(document.activeElement))).toBe(true);
      await expect(review.getByText(passage, { exact: true })).toBeVisible();
      await expect(review.getByText(replacement, { exact: true })).toBeVisible();
      await expect(review.getByRole("status")).toHaveText(zh ? "已更新画布中的选段" : "Passage updated in Canvas");
      await page.keyboard.press("Escape");
      await expect(review).toHaveCount(0);
      if (zh) await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
      await expect(appliedAction).toBeFocused();
      await expect(appliedAction).toBeInViewport({ ratio: 1 });
    }
    if (!conflict) await expect(review.getByRole("status")).toHaveText(zh ? "已更新画布中的选段" : "Passage updated in Canvas");
    await review.getByRole("button", { name: zh ? "在画布中查看" : "View in Canvas", exact: true }).click();
    await expect(review).toHaveCount(0);
    if (conflict) await expect(page.locator("#canvas-panel-artifact")).toBeFocused();
    else {
      const paragraphs = page.locator(".artifact-document .markdown-artifact p");
      const target = paragraphs.last();
      await expect(target).toBeFocused();
      await expect(target).toHaveText(replacement);
      await expect(target).toBeInViewport({ ratio: 1 });
      await expect(paragraphs.first()).toHaveText(replacement);
      await expect(paragraphs.first()).not.toBeInViewport();
      await expect(target).toHaveAttribute("data-rewrite-highlight", "true");
      await expect(paragraphs.first()).not.toHaveAttribute("data-rewrite-highlight", "true");
      await page.screenshot({ path: info.outputPath("applied-passage-in-canvas.png") });
      await expect(target).not.toHaveAttribute("data-rewrite-highlight", "true");
    }
    await verifyCanvas();
    if (!conflict) await returnToComparison();
    await page.reload();
    expect(await readReceipt()).toEqual(receipt);
    if (!conflict) await expect(appliedAction).toBeVisible();
    await inspectSnapshot();
    const history = await request.get(api + "/threads/" + thread.id, { headers });
    expect(history.ok()).toBe(true);
    const detail = await history.json() as { messages: { id: string; parts: { type: string }[] }[] };
    const saved = detail.messages.find(message => message.id === run.input_message_id);
    expect(saved?.parts.find(part => part.type === "artifact_reference")).toMatchObject({
      version: source.version, content, sha256: createHash("sha256").update(content).digest("hex"), selection,
    });
    expect(await readArtifact()).toMatchObject({ version: source.version + 1, content: expectedContent });
    await openSavedDocument(page, source.title, zh);
    await verifyCanvas();
    if (!conflict) {
      const latestContent = notice.extra + "\n\n" + expectedContent;
      const laterEdit = await request.patch(resourceURL, { headers, data: {
        expected_version: source.version + 1, content: latestContent,
      } });
      expect(laterEdit.ok()).toBe(true);
      if (zh) await page.locator("#mobile-conversation-tab").click();
      await appliedAction.click();
      await review.getByRole("button", { name: zh ? "在画布中查看" : "View in Canvas", exact: true }).click();
      await expect(page.locator("#canvas-panel-artifact")).toBeFocused();
      await expect(page.locator(".artifact-document .markdown-artifact p").first()).toHaveText(notice.extra);
      await expect(page.getByText(zh ? "文档已有后续修改，已打开最新内容。" : "This document has changed since the rewrite. Showing the latest content.", { exact: true })).toBeVisible();
      await expect(page.locator('[data-rewrite-highlight="true"]')).toHaveCount(0);
      await returnToComparison();
    }
  });
}

test("a stale draft passage blocks sending until the visitor explicitly reselects it", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const notice = visitorNotice(zh);
  const { thread, source, resourceURL } = await seedDocument(request, notice);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  const chip = page.getByTestId("composer-artifact-reference");
  const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  const send = page.locator(".composer .send-button");

  async function selectPassage(text: string) {
    await page.getByRole("button", { name: zh ? "改写选段" : "Rewrite passage", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: text, exact: true }).check();
    await dialog.getByRole("button", { name: zh ? "继续到对话" : "Continue in chat", exact: true }).click();
  }

  await openSavedDocument(page, source.title, zh);
  await selectPassage(notice.arrival);
  await expect(chip).toContainText(notice.arrival);
  await input.fill(notice.instruction);
  const updated = await request.patch(resourceURL, { headers, data: {
    expected_version: source.version, content: notice.extra + "\n\n" + notice.content,
  } });
  expect(updated.ok()).toBe(true);
  await page.reload();
  const warning = page.getByText(zh ? "文档已变更，请重新选择段落。" : "The document changed. Select the passage again.", { exact: true });
  await expect(warning).toBeVisible();
  await expect(input).toHaveValue(notice.instruction);
  await expect(chip).toHaveCount(0);
  await expect(send).toBeDisabled();

  await page.getByRole("button", { name: zh ? "打开原文" : "Open document", exact: true }).click();
  await expect(page.locator("#canvas-panel-artifact")).toBeFocused();
  await selectPassage(notice.extra);
  await expect(warning).toHaveCount(0);
  await expect(chip).toContainText(notice.extra);
  await expect(chip).not.toContainText(notice.arrival);
  await expect(input).toHaveValue(notice.instruction);
  await expect(send).toBeEnabled();
});

test("a long paragraph keeps the footer reachable and lets the user select exact text", async ({ page, request }, info) => {
  const zh = info.project.name === "mobile";
  const notice = visitorNotice(zh);
  const { thread, source, resourceURL } = await seedDocument(request, notice);
  const title = zh ? "来访须知" : "Visitor notice";
  const longPassage = notice.arrival.repeat(1_300);
  const saved = await request.patch(resourceURL, { headers, data: {
    expected_version: source.version, content: [title, longPassage, notice.closing].join("\r\n\r\n"),
  } });
  expect(saved.ok()).toBe(true);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  await openSavedDocument(page, source.title, zh);
  await page.getByRole("button", { name: zh ? "改写选段" : "Rewrite passage", exact: true }).click();
  const picker = page.getByRole("dialog");
  await picker.getByRole("radio").nth(1).check();
  const next = picker.getByRole("button", { name: zh ? "继续到对话" : "Continue in chat" });
  await expect(next).toBeDisabled();
  await expect(next).toBeInViewport({ ratio: 1 });
  await expect(picker.getByRole("status")).toBeVisible();
  await picker.getByRole("button", { name: zh ? "自由选取" : "Select text" }).click();
  const raw = picker.getByRole("textbox");
  await raw.focus();
  await raw.press("Shift+ArrowRight");
  await raw.press("Shift+ArrowRight");
  await expect(picker.locator("mark")).toHaveText(title.slice(0, 2));
  await next.click();
  await expect(page.locator(".composer-selected-passage")).toHaveText(title.slice(0, 2));
});

async function applySeededRewrite(request: APIRequestContext, runURL: string, source: ArtifactResource,
  selection: { start: number; end: number }, instruction: string) {
  const response = await request.post(runURL, { headers, data: {
    input: instruction,
    artifact_references: [{ artifact_id: source.id, expected_version: source.version, selection }],
  } });
  expect(response.status()).toBe(202);
  const run = await response.json() as Run;
  const runPath = api + "/runs/" + run.id;
  await expect.poll(async () => (await (await request.get(runPath, { headers })).json()).status,
    { timeout: 20_000 }).toBe("completed");
  const applied = await request.post(runPath + "/apply-rewrite", { headers });
  expect(applied.status()).toBe(200);
}

test("a rewrite inside a tall paragraph scrolls the exact sentence into the canvas", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const notice = visitorNotice(zh);
  const filler = (notice.arrival + " ").repeat(90);
  const before = [notice.replacement, notice.passage, filler, filler].join(" ") + " ";
  const linked = "[" + notice.replacement + "](https://example.com/visiting)";
  const body = [linked, notice.passage, filler, filler, "**" + notice.passage + "**", filler, notice.replacement].join(" ");
  const prefix = "# " + notice.heading + "\n\n";
  const start = body.lastIndexOf(notice.passage);
  const selection = { start: prefix.length + start, end: prefix.length + start + notice.passage.length };
  const { thread, source, runURL } = await seedDocument(request, { ...notice, content: prefix + body, selection });
  await applySeededRewrite(request, runURL, source, selection, notice.instruction);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.emulateMedia({ reducedMotion: zh ? "reduce" : "no-preference" });
  await page.goto("/studio?thread=" + thread.id);
  await page.getByRole("button", { name: zh ? "查看已应用的修改" : "View applied change", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: zh ? "在画布中查看" : "View in Canvas", exact: true }).click();
  const paragraph = page.locator(".artifact-document .markdown-artifact p");
  await expect(paragraph).toBeFocused();
  const replacement = notice.replacement;
  await expect.poll(() => paragraph.evaluate((element, { start, replacement }) => {
    const content = element.textContent!;
    function rangeAt(offset: number) {
      const nodes = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const end = offset + replacement.length;
      let consumed = 0;
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        const next = consumed + node.textContent!.length;
        if (consumed <= offset && offset < next) range.setStart(node, offset - consumed);
        if (consumed < end && end <= next) {
          range.setEnd(node, end - consumed);
          return range;
        }
        consumed = next;
      }
      throw new Error("Sentence offset exceeds the rendered paragraph");
    }
    const panel = element.closest("#canvas-panel-artifact")!.getBoundingClientRect();
    const toolbar = document.querySelector(".artifact-workspace-toolbar")!.getBoundingClientRect();
    const top = Math.max(panel.top, toolbar.bottom, 0);
    const bottom = Math.min(panel.bottom, innerHeight);
    const targetRange = rangeAt(start);
    const target = targetRange.getClientRects()[0];
    const highlight = CSS.highlights?.get("artifact-rewritten-passage");
    const color = getComputedStyle(element, "::highlight(artifact-rewritten-passage)").backgroundColor;
    return {
      tall: element.getBoundingClientRect().height > 2 * (bottom - top),
      exactSentence: content.slice(start, start + replacement.length),
      targetVisible: target.top >= top && target.bottom <= bottom,
      earlierAbove: rangeAt(content.indexOf(replacement)).getClientRects()[0].bottom < top,
      laterBelow: rangeAt(content.lastIndexOf(replacement)).getClientRects()[0].top > bottom,
      visibleHighlight: !matchMedia("(prefers-reduced-motion: reduce)").matches || !("highlights" in CSS)
        || (color !== "" && color !== "transparent" && !/^rgba\(.+,\s*0\)$/.test(color)),
      exactHighlight: !("highlights" in CSS) || Boolean(highlight && Array.from(highlight).some(range =>
        range.startContainer === targetRange.startContainer && range.startOffset === targetRange.startOffset && range.toString() === replacement)),
    };
  }, { start: before.length, replacement })).toEqual({
    tall: true, exactSentence: replacement, targetVisible: true, earlierAbove: true, laterBelow: true, exactHighlight: true, visibleHighlight: true,
  });
  await page.screenshot({ path: info.outputPath("rewritten-sentence-in-long-paragraph.png") });
});

test("a receipt opens an unlisted document and a delayed second opening respects the user's focus", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const notice = visitorNotice(zh);
  const { thread, source, runURL, resourceURL } = await seedDocument(request, notice);
  await applySeededRewrite(request, runURL, source, notice.selection, notice.instruction);
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  let filtered = 0;
  await page.route(url => url.pathname === "/v1/threads/" + thread.id + "/artifacts", async route => {
    const result = await route.fetch();
    expect(result.ok()).toBe(true);
    const documents = await result.json() as ArtifactResource[];
    expect(documents.some(document => document.id === source.id)).toBe(true);
    await route.fulfill({ response: result, json: documents.filter(document => document.id !== source.id) });
    filtered++;
  });
  const view = page.getByRole("dialog").getByRole("button", { name: zh ? "在画布中查看" : "View in Canvas", exact: true });
  async function openReceipt() {
    await page.getByRole("button", { name: zh ? "查看已应用的修改" : "View applied change", exact: true }).click();
    await expect(view).toBeEnabled();
  }
  await page.goto("/studio?thread=" + thread.id);
  await openReceipt();
  await expect.poll(() => filtered).toBeGreaterThan(0);
  await expect(page.getByRole("tab", { name: source.title, exact: true, includeHidden: true })).toHaveCount(0);
  await expect(page.locator(`[data-artifact-id="${source.id}"]`)).toHaveCount(0);
  const read = page.waitForResponse(response => response.url() === resourceURL && response.request().method() === "GET");
  await view.click();
  expect((await read).ok()).toBe(true);
  const target = page.locator(".artifact-document .markdown-artifact p").filter({ hasText: notice.replacement });
  await expect(target).toBeFocused();
  await expect(target).toHaveAttribute("data-rewrite-highlight", "true");

  await page.getByRole("button", { name: zh ? "返回修改对照" : "Back to comparison", exact: true }).click();
  await expect(view).toBeEnabled();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let intercepted = false;
  let finished!: () => void;
  const settled = new Promise<void>(resolve => { finished = resolve; });
  await page.route(resourceURL, async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    intercepted = true;
    await gate;
    try { await route.fulfill({ response }); } finally { finished(); }
  }, { times: 1 });
  await view.click();
  await expect.poll(() => intercepted).toBe(true);
  const contextTab = page.locator("#canvas-tab-context");
  try {
    await expect(page.getByRole("status").filter({ hasText: zh ? "正在定位改写处" : "Finding the passage" })).toBeVisible();
    await contextTab.click();
    await expect(contextTab).toBeFocused();
    await expect(contextTab).toHaveAttribute("aria-selected", "true");
  } finally {
    release();
  }
  await settled;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(contextTab).toBeFocused();
  await expect(contextTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator('[data-rewrite-highlight="true"]')).toHaveCount(0);

  await page.reload({ waitUntil: "domcontentloaded" });
  await openReceipt();
  await view.click();
  await expect(target).toBeFocused();
  await expect(target).toHaveAttribute("data-rewrite-highlight", "true");
  await expect(target).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#studio-canvas-panel")).toHaveAttribute("aria-hidden", "false");
  await expect(target).not.toHaveAttribute("data-rewrite-highlight", "true");
  await expect(target).toBeFocused();
  await expect(page.locator("#studio-canvas-panel")).toHaveAttribute("aria-hidden", "false");
});

test("a lost confirmation reopens the saved edit without applying it twice", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const mobile = info.project.name === "mobile";
  const notice = visitorNotice(false);
  const { thread, source, resourceURL, runURL } = await seedDocument(request, notice);
  const response = await request.post(runURL, { headers, data: {
    input: notice.instruction, artifact_references: [{ artifact_id: source.id, expected_version: source.version, selection: notice.selection }],
  } });
  expect(response.status()).toBe(202);
  const run = await response.json() as Run;
  await expect.poll(async () => (await (await request.get(api + "/runs/" + run.id, { headers })).json()).status).toBe("completed");

  const prefix = api + "/runs/" + run.id;
  await page.route(prefix + "/rewrite-preview", route => route.abort("failed"));
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=" + thread.id);
  if (mobile) await page.locator("#mobile-conversation-tab").click();
  await page.getByRole("button", { name: "Review change", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Review change", exact: true });
  const retry = dialog.getByRole("button", { name: "Check again", exact: true });
  await expect(retry).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Apply change", exact: true })).toHaveCount(0);
  await page.unroute(prefix + "/rewrite-preview");
  await retry.click();
  const confirm = dialog.getByRole("button", { name: "Apply change", exact: true });
  await expect(confirm).toBeEnabled();
  await page.route(prefix + "/apply-rewrite", async route => {
    const persisted = await route.fetch();
    expect(persisted.status()).toBe(200);
    await route.abort("failed");
  }, { times: 1 });
  await confirm.click();
  await expect(dialog.getByRole("status")).toHaveText("Passage updated in Canvas");
  await expect(confirm).toHaveCount(0);
  await page.reload();
  await page.getByRole("button", { name: "View applied change", exact: true }).click();
  await expect(dialog.getByText(notice.replacement, { exact: true })).toBeVisible();
  await expect(confirm).toHaveCount(0);
  const refreshed = await request.get(resourceURL, { headers });
  expect(refreshed.ok()).toBe(true);
  expect(await refreshed.json()).toMatchObject({ version: source.version + 1,
    content: notice.content.slice(0, notice.selection.start) + notice.replacement + notice.content.slice(notice.selection.end),
  });
});
