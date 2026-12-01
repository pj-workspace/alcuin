import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

for (const motion of ["no-preference", "reduce"] as const) {
  test(`ask from a sent file preserves the selected paragraph and question (${motion})`, async ({ page, request }, info) => {
    test.setTimeout(60_000);
    const zh = info.project.name === "mobile";
    const title = zh ? "阅读室开放安排" : "Reading room hours";
    const name = zh ? "阅读室安排.txt" : "Reading room notes.md";
    const quote = zh ? "周五下午两点开放。" : "The reading room opens at 2 pm on Friday.";
    const heading = zh ? "📚 查阅安排" : "# 📚 Reading room schedule";
    const context = zh ? "请提前十分钟到服务台登记。" : "Please register at the desk ten minutes before arrival.";
    const paginated = motion === "reduce";
    const entry = zh ? "今日阅览登记。" : "Reading room log.";
    const prefix = paginated ? (entry + "\n").repeat(Math.floor(1998 / ([...entry].length + 1))) + "\n" : "";
    const text = prefix + [heading, quote, context, quote].join("\n\n");
    const question = zh ? "我应该几点到服务台？" : "When should I arrive at the desk?";
    const threadResponse = await request.post(api + "/threads", {
      headers, data: { agent_id: "agt_operations", title, context: {} },
    });
    expect(threadResponse.status()).toBe(201);
    const thread = await threadResponse.json();
    const runURL = `${api}/threads/${thread.id}/runs`;
    const upload = await request.post(api + "/attachments", { headers, multipart: {
      upload_id: randomUUID(), file: { name, mimeType: zh ? "text/plain" : "text/markdown", buffer: Buffer.from(text) },
    } });
    expect(upload.status()).toBe(201);
    const attachment = await upload.json();
    const original = await request.post(runURL, { headers, data: {
      input: zh ? "请帮我看看这份开放安排。" : "Please review the reading room schedule.", attachment_ids: [attachment.id],
    } });
    expect(original.status()).toBe(202);
    const firstRun = await original.json();
    await expect.poll(async () => (await (await request.get(`${api}/runs/${firstRun.id}`, { headers })).json()).status).toBe("completed");

    await page.addInitScript(language => localStorage.setItem("alcuin-locale", language), zh ? "zh" : "en");
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto(`/studio?thread=${thread.id}`);
    const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
    await draft.fill(question);
    const sendRequests: string[] = [];
    page.on("request", req => { if (req.url() === runURL && req.method() === "POST") sendRequests.push(req.url()); });
    const originalFile = page.locator(".user-message").getByRole("button", {
      name: (zh ? "预览 " : "Preview ") + name, exact: true,
    });
    await originalFile.click();
    const reader = page.getByRole("dialog", { name, exact: true });
    await expect(reader).toBeVisible();
    const animation = await reader.evaluate(el => getComputedStyle(el).animationName);
    if (motion === "reduce") expect(animation).toBe("none");
    else expect(animation).not.toBe("none");
    if (paginated) {
      const next = reader.getByRole("button", { name: zh ? "下一部分" : "Next section" });
      const back = reader.getByRole("button", { name: zh ? "上一部分" : "Previous section" });
      const sourcePath = `/v1/threads/${thread.id}/attachments/${attachment.id}/passage-source`;
      const laterSection = (url: URL) => url.pathname === sourcePath && Number(url.searchParams.get("offset")) > 0;
      await expect(reader.getByRole("radio", { name: entry, exact: true }).first()).toBeVisible();
      await page.route(laterSection, route => route.fulfill({ status: 503, body: "" }), { times: 1 });
      await next.click();
      await expect(reader.getByRole("alert")).toBeVisible();
      const retried = page.waitForResponse(res => laterSection(new URL(res.url())) && res.status() === 200);
      await reader.getByRole("button", { name: zh ? "重试" : "Retry", exact: true }).click();
      const secondPage = await (await retried).json();
      expect(secondPage.start).toBeGreaterThan(0);
      expect(secondPage.total).toBe([...text].length);
      expect(secondPage.text).toBe([...text].slice(secondPage.start, secondPage.end).join(""));
      await back.click();
      await expect(reader.getByRole("radio", { name: entry, exact: true }).first()).toBeVisible();
      await expect(back).toBeDisabled();
      await next.click();
      await expect(reader.getByText(zh ? "第 2 部分" : "Section 2", { exact: true })).toBeVisible();
    }
    // The API counts Unicode code points, including the astral character in the heading.
    const excerpt = paginated ? (zh ? "下午两点" : "at 2 pm") : quote;
    const start = Array.from(text.slice(0, text.lastIndexOf(excerpt))).length;
    const previewURL = `${api}/threads/${thread.id}/passage-preview`;
    const previews: number[] = [];
    page.on("request", req => { if (req.url() === previewURL && req.method() === "POST") previews.push(req.postDataJSON().start); });
    const resolved = page.waitForResponse(res => res.url() === previewURL && res.request().method() === "POST" && res.request().postDataJSON().start === start);
    const duplicates = reader.getByRole("radio", { name: quote, exact: true });
    await expect(duplicates).toHaveCount(2);
    if (zh) {
      await duplicates.last().click();
    } else {
      const previous = reader.getByRole("radio", { name: context, exact: true });
      await previous.click();
      await previous.press("ArrowDown");
    }
    await expect(duplicates.last()).toBeChecked();
    if (paginated) {
      const paragraph = reader.locator("[data-source-text]").filter({ hasText: quote }).last();
      await paragraph.evaluate((element, substring) => {
        const node = element.firstChild!;
        const index = node.textContent!.indexOf(substring);
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + substring.length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      }, excerpt);
    }
    const ask = reader.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt", exact: true });
    await expect(ask).toBeInViewport();
    await page.screenshot({ path: info.outputPath("selected-paragraph.png"), scale: "css", animations: "disabled" });
    const preview = await resolved;
    expect(preview.status()).toBe(200);
    const snapshot = await preview.json();
    const beforeAsk = [...previews];
    if (zh) await draft.evaluate(input => {
      window.addEventListener("click", () => {
        input.dataset.focusedDuringTap = String(document.activeElement === input);
      }, { once: true });
    });
    await ask.click();
    if (zh) await expect(draft).toHaveAttribute("data-focused-during-tap", "true");
    const pointer = { attachment_id: attachment.id, start, end: start + Array.from(excerpt).length };
    expect(snapshot).toMatchObject({ ...pointer, source_message_id: firstRun.input_message_id, type: "attachment_passage", name, match: excerpt });
    await expect(draft).toBeFocused();
    expect(previews).toEqual(beforeAsk);
    await expect(draft).toHaveValue(question);
    const chip = page.getByTestId("composer-passage-reference");
    await expect(chip).toContainText(excerpt);
    const view = { name: zh ? `查看引用原文：${name}` : `View referenced passage: ${name}`, exact: true };
    const source = page.getByRole("dialog", { name: zh ? `引用原文：${name}` : `Referenced passage: ${name}`, exact: true });
    await page.screenshot({ path: info.outputPath("question-with-source.png"), scale: "css", animations: "disabled" });
    await chip.getByRole("button", view).click();
    await expect(source.locator("mark")).toHaveText(excerpt);
    await page.keyboard.press("Escape");
    expect(sendRequests).toEqual([]);
    const acceptance = page.waitForResponse(res => res.url() === runURL && res.request().method() === "POST");
    await page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }).click();
    const accepted = await acceptance;
    expect(accepted.status()).toBe(202);
    expect(accepted.request().postDataJSON()).toMatchObject({ input: question, passage_reference: pointer });
    const run = await accepted.json();
    const reply = page.locator(".conversation-turn").last().locator(".agent-turn");
    await expect(reply).toContainText("1:50", { timeout: 20_000 });
    await expect(reply.locator("blockquote").first()).toContainText(excerpt);
    const history = await request.get(`${api}/threads/${thread.id}`, { headers });
    expect(history.ok()).toBe(true);
    const saved = await history.json();
    expect(saved.messages.find((msg: { id: string }) => msg.id === run.input_message_id)?.parts).toEqual([{ type: "text", text: question }, snapshot]);
    expect(saved.runs).toHaveLength(2);
    await page.reload();
    const sent = page.locator(".user-message").filter({ hasText: question });
    await sent.getByRole("button", view).click();
    await expect(source.locator("mark")).toHaveText(excerpt);
    expect(sendRequests).toEqual([runURL]);
  });
}
