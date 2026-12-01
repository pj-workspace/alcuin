import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { ExecutionEvent, MessageReferencePart, MessageSearchHit, Run, Thread, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

async function completed(request: APIRequestContext, id: string) {
  async function get() {
    const res = await request.get(api + "/runs/" + id, { headers });
    expect(res.ok()).toBe(true);
    return await res.json() as Run & { events: ExecutionEvent[] };
  }
  await expect.poll(async () => (await get()).status, { timeout: 30_000 }).toBe("completed");
  return get();
}

async function seed(request: APIRequestContext, title: string, input: string) {
  const created = await request.post(api + "/threads", { headers, data: { agent_id: "agt_operations", title } });
  expect(created.ok()).toBe(true);
  const thread: Thread = await created.json();
  const accepted = await request.post(api + "/threads/" + thread.id + "/runs", { headers, data: { input } });
  expect(accepted.status()).toBe(202);
  const run = await completed(request, (await accepted.json()).id);
  return { thread, run };
}

function pointer({ thread_id, run_id, role, start, end }: MessageSearchHit) {
  return { thread_id, run_id, role, start, end };
}

test("uses two conversation excerpts in a new chat and revisits each original message", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const handover = zh ? "早班交接 · 结账故障" : "Morning shift · Checkout incident";
  const recovery = zh ? "晚班交接 · 恢复情况" : "Evening shift · Recovery report";
  const firstQuery = zh ? "保留晚班值守" : "keep the evening shift on call";
  const firstText = zh ? "结账恢复前先保留晚班值守。九点前核对失败的支付记录。"
    : "Until checkout recovers, keep the evening shift on call. Check failed payments before 9 AM.";
  const first = await seed(request, handover, firstText);
  const second = await seed(request, recovery, zh ? "请总结当前进展。" : "Summarize the current incident.");
  const secondQuery = "Checkout latency is recovering";
  const question = zh ? "比较这两段交班资料，说明还有哪些事项需要跟进。" : "Compare the two records and explain what still needs attention.";

  await page.addInitScript(zh => {
    localStorage.setItem("alcuin-locale", zh ? "zh" : "en");
    localStorage.setItem("alcuin-theme", zh ? "dark" : "light");
  }, zh);
  if (zh) await page.emulateMedia({ reducedMotion: "reduce" });
  const submitted: Record<string, unknown>[] = [];
  const runs = /\/v1\/threads\/[^/]+\/runs$/;
  page.on("request", req => {
    if (runs.test(req.url()) && req.method() === "POST") submitted.push(req.postDataJSON());
  });
  await page.goto("/studio?thread=new");
  if (zh) await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const editor = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const launcher = page.getByRole("button", { name: zh ? "搜索或跳转" : /Search or jump to/i });
  const dialog = page.getByRole("dialog", { name: zh ? "搜索工作区" : "Search workspace" });
  const box = dialog.getByRole("combobox");
  const click = (item: Locator) => zh ? item.tap() : item.click();
  const add = dialog.getByRole("button", { name: zh ? "加入草稿" : "Add to draft" });
  const remove = page.getByRole("button", { name: zh ? "移除片段" : "Remove excerpt" });
  async function open() {
    if (zh) await launcher.tap(); else await page.keyboard.press("Control+k");
    await click(dialog.getByRole("button", { name: zh ? "选择消息片段" : "Select excerpts" }));
    await expect(box).toBeFocused();
  }
  async function pick(query: string, thread: Thread, role: "user" | "assistant") {
    const response = page.waitForResponse(res => res.url().endsWith("/v1/search/messages") &&
      res.request().postDataJSON()?.query === query);
    await box.fill(query);
    const hit = ((await (await response).json()) as MessageSearchHit[]).find(item => item.thread_id === thread.id && item.role === role);
    expect(hit).toBeDefined();
    // These tests may share the seeded workspace. The new handover is the most recent matching message.
    const result = dialog.getByRole("option").filter({ hasText: thread.title }).filter({ hasText: query }).first();
    if (!zh && await result.getAttribute("id") === await box.getAttribute("aria-activedescendant")) await box.press("Enter");
    else await click(result);
    await expect(result).toHaveAttribute("aria-selected", "true");
    return hit!;
  }

  await editor.fill(question);
  await open();
  await pick(firstQuery, first.thread, "user");
  if (zh) await click(dialog.getByRole("button", { name: "关闭", exact: true })); else await box.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(remove).toHaveCount(0);
  await open();
  const hit1 = await pick(firstQuery, first.thread, "user");
  const hit2 = await pick(secondQuery, second.thread, "assistant");
  await page.screenshot({ path: info.outputPath("search-selection.png"), scale: "css", animations: "disabled" });
  await click(add);
  await expect(remove).toHaveCount(2);
  await click(remove.nth(1));
  await expect(remove).toHaveCount(1);
  await open();
  await pick(secondQuery, second.thread, "assistant");
  await click(add);
  await expect(remove).toHaveCount(2);
  await page.reload();
  await expect(editor).toHaveValue(question);
  await expect(page.locator(".studio-welcome-prompts")).toHaveCount(0);
  const refs = [hit1, hit2];
  const snapshots: MessageReferencePart[] = [];
  for (const hit of refs) {
    const detail = await request.get(api + "/threads/" + hit.thread_id, { headers });
    const messages = (await detail.json() as { messages: ThreadMessage[] }).messages;
    const source = messages.find(item => item.run_id === hit.run_id && item.role === hit.role)!;
    const text = source.parts.filter(part => part.type === "text").map(part => part.text).join("");
    const excerpt = [...text].slice(hit.start, hit.end).join("");
    snapshots.push({ ...pointer(hit), type: "message_reference", thread_title: hit.thread_title, created_at: hit.created_at, excerpt });
    const entry = page.locator("details").filter({ has: page.locator("summary strong", { hasText: hit.thread_title }) });
    await click(entry.locator("summary"));
    await expect(entry.locator("blockquote")).toHaveText(excerpt, { useInnerText: true });
    await expect(entry.locator("time")).toHaveAttribute("datetime", hit.created_at);
    await expect(entry.locator("summary")).toContainText(hit.role === "assistant" ? (zh ? "助手" : "Assistant") : (zh ? "用户" : "User"));
    await click(entry.locator("summary"));
  }
  expect(submitted).toHaveLength(0);
  await page.screenshot({ path: info.outputPath("restored-draft.png"), scale: "css", animations: "disabled" });
  const receipt = page.waitForResponse(res => runs.test(res.url()) && res.request().method() === "POST");
  await click(page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true }));
  const response = await receipt;
  expect(response.status()).toBe(202);
  const run = await completed(request, (await response.json()).id);
  expect(submitted).toHaveLength(1);
  expect(submitted[0].input).toBe(question);
  expect(submitted[0].message_references).toEqual(refs.map(pointer));
  const citations = run.events.filter(e => e.type === "citation.created" && e.payload.source === "conversation");
  expect(citations).toHaveLength(2);
  expect(new Set(citations.map(item => item.payload.citation_id)).size).toBe(2);
  const detail = await request.get(api + "/threads/" + run.thread_id, { headers });
  const sent = (await detail.json() as { messages: ThreadMessage[] }).messages.find(item => item.run_id === run.id && item.role === "user");
  expect(sent?.parts.filter(part => part.type === "message_reference")).toEqual(snapshots);
  await expect(page).toHaveURL(url => url.searchParams.get("thread") === run.thread_id);
  const turn = page.locator(`.conversation-turn[data-run-id="${run.id}"]`);
  const markers = turn.locator(".agent-turn .citation-inline");
  const original = zh ? "查看原消息" : "Open original message";
  for (const [i, part] of snapshots.entries()) {
    await expect(markers).toHaveCount(2);
    const stored = turn.locator(".user-message details").nth(i);
    await click(stored.locator("summary"));
    await expect(stored.locator("blockquote")).toHaveText(part.excerpt);
    await expect(stored.getByRole("link", { name: original })).toBeVisible();
    await click(stored.locator("summary"));
    await click(markers.nth(i));
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview.locator("blockquote")).toHaveText(part.excerpt);
    await page.screenshot({ path: info.outputPath(`answer-source-${part.role}.png`), scale: "css", animations: "disabled" });
    await click(preview.getByRole("link", { name: original }));
    async function verifyLanding() {
      await expect(page).toHaveURL(url => url.searchParams.get("thread") === part.thread_id &&
        url.searchParams.get("run") === part.run_id && url.searchParams.get("speaker") === part.role &&
        url.searchParams.get("start") === String(part.start) && url.searchParams.get("end") === String(part.end));
      const target = page.locator(`.conversation-turn[data-run-id="${part.run_id}"] .${part.role === "user" ? "user" : "agent"}-turn`);
      await expect(target).toBeFocused();
      await expect(target).toBeInViewport();
      await expect.poll(() => target.evaluate(el => {
        const matches: string[] = [];
        CSS.highlights.get("alcuin-message-match")?.forEach(range => {
          if (range instanceof Range && el.contains(range.commonAncestorContainer)) matches.push(range.toString());
        });
        return matches;
      })).toEqual([part.excerpt]);
    }
    await verifyLanding();
    await page.reload();
    await verifyLanding();
    await page.screenshot({ path: info.outputPath(`source-message-${part.role}.png`), scale: "css", animations: "disabled" });
    await click(page.getByRole("link", { name: zh ? "返回引用处" : "Back to citation" }));
    await expect(markers.nth(i)).toBeFocused();
    await expect(markers.nth(i)).toBeInViewport();
  }
});
