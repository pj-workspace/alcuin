import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Route } from "@playwright/test";
import type { ExecutionEvent, Run, ThreadMessage } from "../../packages/contracts/src/index";

const api = "http://localhost:8100/v1";
const headers = { "X-Alcuin-Workspace": "ws_demo" };
const title = "发布前核对手册";
const policy = "根据《Release Readiness Policy》，发布前须指定回滚负责人，验证监控告警，并保存审批记录。";
const question = "结合网页介绍和发布手册，哪些能力由平台提供，哪些事项需要发布负责人确认？";

async function createThread(request: APIRequestContext, content = policy) {
  async function post(path: string, data?: unknown) {
    const res = await request.post(api + path, { headers, data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  }
  const source = await post("/knowledge/sources", { name: "发布手册 " + randomUUID() });
  const doc = await post(`/knowledge/sources/${source.id}/documents`, {
    title, content, metadata: { page_number: 1 },
  });
  expect(doc.indexed).toBe(true);
  const catalog = await request.get(api + "/extensions", { headers });
  expect(catalog.ok()).toBe(true);
  const tools = ["web.search", "knowledge.search"];
  const extensions = (await catalog.json() as Array<{
    manifest_id: string; manifest: { contributions: { tools?: { name: string }[] } };
  }>).filter(ext => ext.manifest.contributions.tools?.some(t => tools.includes(t.name))).map(ext => ext.manifest_id);
  const agent = await post("/agents", {
    slug: "source-review-" + randomUUID(), definition: {
      identity: { name: "发布资料助手" }, instructions: "Answer using the supplied source evidence.",
      model: { provider: "deepseek", model: "deepseek-v4-flash-vision-exp", credential_ref: "secret://workspace/deepseek-primary" },
      tools, extensions, knowledge: [source.id],
    },
  });
  await post(`/agents/${agent.id}/publish`);
  const thread = await post("/threads", { agent_id: agent.id, title: "发布准备与平台能力" });
  return { thread, sourceId: source.id as string, documentId: doc.document.id as string };
}

async function runEvents(request: APIRequestContext, runId: string) {
  async function read() {
    const response = await request.get(`${api}/runs/${runId}`, { headers });
    expect(response.ok()).toBe(true);
    return response.json() as Promise<Run & { events: ExecutionEvent[] }>;
  }
  await expect.poll(async () => (await read()).status, { timeout: 25_000 }).toBe("completed");
  return (await read()).events;
}

test("compares two recorded sources in a follow-up and reopens their original evidence", async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const zh = info.project.name === "mobile";
  const { thread } = await createThread(request);
  const runsUrl = `${api}/threads/${thread.id}/runs`;
  const submitted: Record<string, unknown>[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url() === runsUrl) submitted.push(req.postDataJSON());
  });
  await page.addInitScript((locale) => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", locale === "zh" ? "light" : "dark");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async () => { sessionStorage.setItem("unexpected-clipboard", "true"); },
      readText: async () => { sessionStorage.setItem("unexpected-clipboard", "true"); return ""; },
    } });
  }, zh ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  await expect(page.getByRole("textbox", { name: /^(Message input|消息输入)$/ })).toBeVisible();
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const send = page.getByRole("button", { name: zh ? "发送消息" : "Send message", exact: true });
  async function submit(text: string) {
    await draft.fill(text);
    const receipt = page.waitForResponse(r => r.url() === runsUrl && r.request().method() === "POST");
    await send.click();
    const response = await receipt;
    expect(response.status()).toBe(202);
    const run = await response.json() as Run;
    const events = await runEvents(request, run.id);
    await expect(send).toBeVisible();
    return { run, events };
  }
  const turns = page.locator(".conversation-turn");
  const originals: ExecutionEvent[] = [];
  const prompts = [
    ["请联网查找 Alcuin 平台能提供哪些能力。", "web.search"],
    ["请检索知识库，核对发布前需要完成哪些检查。", "knowledge.search"],
  ] as const;
  for (const [prompt, tool] of prompts) {
    const { events } = await submit(prompt);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "tool.completed", payload: expect.objectContaining({ tool, status: "succeeded" }) }),
    ]));
    const event = events.find(e => e.type === "citation.created");
    expect(event?.payload.snippet).toBeTruthy();
    originals.push(event!);
  }
  async function expandSource(turn: Locator) {
    const history = turn.getByRole("button", { name: zh ? "查看引用来源" : "View cited sources", exact: true });
    if (await history.isVisible()) await history.click();
    const list = turn.getByRole("region", { name: zh ? "来源与证据" : "Sources & evidence", exact: true }).locator(".citation-sources-toggle").first();
    await expect(list).toBeVisible();
    if (await list.getAttribute("aria-expanded") !== "true") await list.click();
    const row = turn.locator(".citation-source-row").first();
    if (await row.getAttribute("aria-expanded") !== "true") await row.click();
    return turn.getByRole("button", { name: zh ? "加入提问" : "Add to question", exact: true }).first();
  }
  await draft.fill(question);
  for (let i = 0; i < originals.length; i++) {
    const turn = turns.nth(i);
    await (await expandSource(turn)).click();
    await expect(draft).toBeFocused();
    await expect(turn.getByRole("button", { name: zh ? "已加入提问" : "Added to question", exact: true })).toBeDisabled();
  }
  await expect(draft).toHaveValue(question);
  expect(submitted).toHaveLength(2);
  const reviewLabel = zh ? "查看提问来源" : "Review question sources";
  const tray = page.getByRole("button", { name: reviewLabel, exact: true });
  const review = page.getByRole("dialog", { name: reviewLabel, exact: true });
  const items = review.locator(".citation-draft-item");
  await expect(tray).toContainText("2");
  // Fail only the first restoration call. Retry and all content reads use the real API.
  await page.route("**/citation-preview", route => route.abort("failed"), { times: 1 });
  await page.reload();
  await expect(page.locator(".composer .send-button")).toBeDisabled();
  await tray.click();
  const retry = items.getByRole("button", { name: zh ? "重新加载引用" : "Retry source" });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(items.locator("blockquote")).toHaveCount(2);
  await items.nth(1).getByRole("button", { name: zh ? /^移除/ : /^Remove / }).click();
  await expect(items).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tray).toBeFocused();
  await (await expandSource(turns.nth(1))).click();
  await expect(tray).toContainText("2");
  await expect(draft).toHaveValue(question);
  await expect(draft).toBeFocused();
  expect(submitted).toHaveLength(2);
  if (zh) expect((await tray.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: info.outputPath("selected-sources-draft.png"), scale: "css" });
  await tray.click();
  for (const [i, source] of originals.entries()) {
    await expect(items.nth(i).locator("blockquote")).toHaveText(source.payload.snippet);
  }
  await expect(review).not.toContainText("knowledge://");
  await review.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
  const boxes = await items.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
  if (zh) {
    expect(boxes[1].y).toBeGreaterThanOrEqual(boxes[0].bottom);
  } else {
    expect(boxes[1].left).toBeGreaterThanOrEqual(boxes[0].right);
  }
  await page.screenshot({ path: info.outputPath("selected-sources-review.png"), scale: "css" });
  if (zh) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(review).toHaveCSS("animation-name", "none");
  }
  await review.getByRole("button", { name: zh ? "返回提问" : "Back to question", exact: true }).click();
  await expect(draft).toBeFocused();
  await page.route(runsUrl, route => route.fulfill({ status: 503, json: { detail: "Temporary interruption" } }), { times: 1 });
  await send.click();
  await expect(page.getByText("Temporary interruption", { exact: true }).first()).toBeVisible();
  await expect(draft).toHaveValue(question);
  await expect(tray).toContainText("2");
  const finalInput = question + " 请生成核对清单。";
  const { run, events } = await submit(finalInput);
  const pointers = originals.map(e => ({ run_id: e.run_id, event_id: e.id }));
  expect(submitted).toHaveLength(4);
  expect(submitted[3].input).toBe(finalInput);
  expect(submitted[3].citation_references).toEqual(pointers);
  expect(JSON.stringify(submitted[3])).not.toContain(policy);
  expect(events.filter(e => e.type.startsWith("tool."))).toEqual([]);
  const reused = events.filter(e => e.type === "citation.created");
  expect(reused).toHaveLength(2);
  expect(new Set(reused.map(e => e.payload.citation_id)).size).toBe(2);
  const answer = turns.last().locator(".agent-turn");
  for (const [i, original] of originals.entries()) {
    expect(reused[i].payload).toMatchObject({
      source_run_id: original.run_id, source_event_id: original.id, retrieved_at: original.timestamp,
      locator: original.payload.locator, snippet: original.payload.snippet,
    });
    await expect(answer.locator(".markdown-content p").filter({ has: page.locator(".citation-inline") }).nth(i)).toContainText(original.payload.snippet);
  }
  const response = await request.get(`${api}/threads/${thread.id}`, { headers });
  expect(response.ok()).toBe(true);
  const detail = await response.json() as { messages: ThreadMessage[] };
  const user = detail.messages.find(m => m.run_id === run.id && m.role === "user");
  expect(user?.parts.filter(p => p.type === "citation_reference")).toMatchObject(originals.map((e, i) => ({
    ...pointers[i], snippet: e.payload.snippet, locator: e.payload.locator, retrieved_at: e.timestamp,
  })));
  await page.reload();
  const saved = turns.last().locator(".user-message .citation-snapshot");
  await expect(saved).toHaveCount(2);
  for (const [i, source] of originals.entries()) {
    await saved.nth(i).locator("summary").click();
    await expect(saved.nth(i).locator("blockquote")).toHaveText(source.payload.snippet);
    await saved.nth(i).locator("summary").click();
    await answer.locator(".citation-inline").nth(i).click();
    const preview = page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await expect(preview.locator("blockquote")).toHaveText(source.payload.snippet);
    await expect(preview.locator("time")).toHaveAttribute("datetime", source.timestamp);
    await expect(preview.locator("time")).toContainText(zh ? "沿用之前的来源" : "From an earlier answer");
    if (i === 1) {
      await preview.evaluate(async el => { await Promise.all(el.getAnimations().map(animation => animation.finished)); });
      await preview.screenshot({ path: info.outputPath("reused-source-preview.png"), scale: "css" });
    }
    await preview.getByRole("button", { name: zh ? "关闭证据" : "Close evidence" }).click();
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  const unsent = "请保留这段尚未发送的核对意见。";
  await draft.fill(unsent);
  const originLabel = zh ? "查看首次检索" : "View original retrieval";
  const originDialog = page.getByRole("dialog", { name: zh ? "首次检索" : "Original retrieval", exact: true });
  const back = page.getByRole("button", { name: zh ? "返回刚才的位置" : "Back to previous position", exact: true });
  const target = page.locator('.conversation-turn[data-source-current="true"]');
  const canvas = page.locator("#studio-canvas-panel");
  const canvasTab = page.locator("#mobile-canvas-tab");
  for (const [entry, i] of [["snapshot", 0], ["inline", 1], ["canvas", 0]] as const) {
    const source = originals[i];
    if (entry === "canvas") {
      await expect(canvas.getByRole("tab", { name: "检索核对清单", includeHidden: true })).toHaveCount(1);
      if (zh) {
        await canvasTab.click();
      } else if (await canvas.getAttribute("aria-hidden") === "true") {
        await page.getByRole("button", { name: "Open canvas", exact: true }).click();
      }
      await canvas.locator("#canvas-tab-artifact").click();
      await canvas.getByRole("tab", { name: "检索核对清单", exact: true }).click();
    }
    const marker = (entry === "canvas" ? canvas.locator(".artifact-document") : answer).locator(".citation-inline").nth(i);
    const snapshot = saved.nth(i);
    const trigger = entry === "snapshot" ? snapshot.locator("summary") : marker;
    const surface = entry === "snapshot"
      ? snapshot
      : page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") });
    await trigger.click();
    const launch = surface.getByRole("button", { name: originLabel, exact: true });
    const travel = originDialog.getByRole("button", { name: zh ? "在对话中查看" : "Show in conversation", exact: true });
    const retryOrigin = originDialog.getByRole("button", { name: zh ? "重试" : "Retry", exact: true });
    const originUrl = `${api}/threads/${thread.id}/citation-origin`;
    if (entry === "snapshot") {
      let capture!: (route: Route) => void;
      const pending = new Promise<Route>(resolve => { capture = resolve; });
      await page.route(originUrl, route => capture(route), { times: 1 });
      await launch.click();
      const route = await pending;
      await expect(originDialog.getByRole("status")).toBeVisible();
      await expect(travel).toHaveCount(0);
      await route.fulfill({ status: 503, json: { detail: "Temporary interruption" } });
      await expect(originDialog.getByRole("alert")).toBeVisible();
      await expect(travel).toHaveCount(0);
      await retryOrigin.click();
    } else {
      await launch.click();
    }
    await expect(originDialog).toBeVisible();
    expect(await originDialog.evaluate(el => el.matches("dialog:modal"))).toBe(true);
    await expect(originDialog).toContainText(prompts[i][0]);
    await expect(originDialog.locator("time")).toHaveAttribute("datetime", source.timestamp);
    await expect(originDialog.locator("blockquote")).toHaveText(source.payload.snippet);
    if (entry === "inline") {
      await page.screenshot({ path: info.outputPath("original-retrieval-dialog.png"), scale: "css" });
    }
    const returnAnchor = entry === "snapshot" ? launch : marker;
    const departureY = await returnAnchor.evaluate(el => el.getBoundingClientRect().top);
    await travel.click();
    await expect(originDialog).toBeHidden();
    await expect(target).toHaveCount(1);
    await expect(target.locator(".user-message")).toContainText(prompts[i][0]);
    if (entry === "canvas" && zh) await expect(page.locator("#mobile-conversation-tab")).toHaveAttribute("aria-selected", "true");
    await expect(target).toBeFocused();
    await expect(target.locator(".user-message")).toBeInViewport();
    await expect(back).toHaveCount(1);
    await expect(back).toBeInViewport();
    if (entry === "inline") {
      await page.screenshot({ path: info.outputPath("original-retrieval-conversation.png"), scale: "css" });
    }
    if (entry === "inline") {
      await page.keyboard.press("Tab");
      await expect.poll(() => target.evaluate(el => document.activeElement !== el && el.contains(document.activeElement))).toBe(true);
      await page.keyboard.press("Escape");
    } else await back.click();
    await expect(back).toHaveCount(0);
    await expect(target).toHaveCount(0);
    if (entry === "canvas") {
      await expect(canvas.getByRole("tab", { name: "检索核对清单", exact: true })).toHaveAttribute("aria-selected", "true");
      if (zh) await expect(canvasTab).toHaveAttribute("aria-selected", "true");
    }
    await expect(returnAnchor).toBeFocused();
    await expect(returnAnchor).toBeInViewport();
    await expect.poll(() => returnAnchor.evaluate((el, y) => Math.abs(el.getBoundingClientRect().top - y), departureY)).toBeLessThan(8);
    if (!(await launch.isVisible())) await trigger.click();
    if (entry === "snapshot") {
      await page.route(originUrl, route => route.fulfill({ status: 422, json: { detail: {
        code: "citation_reference_unavailable",
        message: "This source has no usable recorded excerpt in this conversation.",
      } } }), { times: 1 });
      await launch.click();
      await expect(originDialog.getByRole("status")).toContainText(zh ? "无法查看首次检索记录" : "The original retrieval is unavailable");
      await expect(retryOrigin).toHaveCount(0);
      await expect(travel).toHaveCount(0);
    } else {
      await launch.click();
      await expect(originDialog).toContainText(prompts[i][0]);
    }
    await page.keyboard.press("Escape");
    await expect(originDialog).toBeHidden();
    await expect(launch).toBeFocused();
    if (entry !== "snapshot") {
      await surface.getByRole("button", { name: zh ? "关闭证据" : "Close evidence" }).click();
    }
    if (entry === "canvas" && zh) await page.locator("#mobile-conversation-tab").click();
    await expect(draft).toHaveValue(unsent);
  }
  expect(submitted).toHaveLength(4);
  expect(await page.evaluate(() => sessionStorage.getItem("unexpected-clipboard"))).toBeNull();
});

test("reads the recorded knowledge excerpt in its document and keeps the excerpt if context is unavailable", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const clause = "首批流量放行前，回滚负责人须亲自确认上一稳定版本可用。值班同事完成告警试发后，由审批人在发布单上签字并注明时间。";
  const content = [
    "交接班时，先把这次发布当成一件要交给下一班同事继续做的事。发布单的第一段用几句话说明谁会看到变化、他们原先怎样完成工作、这一次会有什么不同。有截图就附上截图；涉及文字调整时，把修改前后的两句话并排列出。这样即使没有参加前一轮讨论，接班的人也能判断现场反馈说的是哪一个变化。",
    "排期由发布负责人和当天值班的同事一起商定。先看客户已经约好的演示、正在进行的数据迁移，以及客服交班的时间，再决定什么时候开始。若两个团队想在同一时段改动同一项服务，应提前商量先后次序，在日历上留下双方都认可的空档，便于出现问题时分别核查。",
    "准备候选版本时，把本次修改涉及的页面、接口和后台任务列在一起。逐项写明负责开发和负责验收的人。若有一项改动需要先升级移动端，版本记录里要写出最低版本号，说明旧设备打开时会看到什么。测试同事用仍在支持范围内的旧设备走一遍，把实际看到的提示记在对应的条目下。",
    "验收材料由实际操作的人填写。以登录为例，应记下使用哪一种账号、从哪个入口进入、登录后跳到了哪一页。碰到异常先保留当时的网络状态和操作顺序，再重新尝试。能稳定出现的问题留给开发同事复查；仅出现一次的现象也记下来，便于发布后和用户反馈对照。",
    "涉及存量数据时，先从测试环境挑几份创建时间不同的记录，检查旧记录打开、修改和再次保存的结果。字段增加了默认值，要看旧记录首次打开时显示什么，也要看保存之后导出的文件。把同一份记录的前后两个版本放在发布单旁边，值班人员就能分清哪些变化符合预期。",
    "准备监控看板时，选几项能说明用户任务是否成功的指标。订单列表打开得快，并不能说明下单成功。负责结算的同事应同时观察提交成功率、支付返回时间和订单写入结果，并记下前一天同一时段的正常范围。观察窗口内若业务量太小，补做一笔测试交易，连同交易时间交给值班人员核查。",
    "看看告警具体会发给谁。轮值表里有人请假，就把接收人换成实际代班的人，并请对方在工作群里应答一次。若白天由开发同事接听、夜间改由统一值班台接听，两边都要有联系方式。把静音时段和恢复提醒的时间写清楚，以免试发结束后遗漏正式提醒。",
    "安排演练的同事提前取出上一次稳定发布的版本，核对登记的编号与实际文件是否一致。在测试环境完整走一遍恢复流程，记录每一步的起止时间。若需要等待缓存生效，就把等待时间也计入恢复时长。遇到必须由另一位同事操作的步骤，先约好联系人，再把姓名和联系方式写进交接记录。",
    "客服需要一份能直接回答用户问题的说明。写清哪些账号先看到新页面，用户如何确认数据已经保存，暂时看不到入口的人可以怎样继续原来的工作。把说明交给一位没有参与开发的同事试读，请他照着文字操作一遍，再把容易理解错的地方改成用户熟悉的说法。",
    "发布负责人在评审前收齐各项验收记录，逐一检查遗留问题。确认可以延后处理的事项，要写明影响范围、临时处理方法和预计修复时间。如果临时处理方法涉及人工协助，应确认当天确实有人接手，并把接手人的回复一并附在记录中。未达成一致的事项留在评审会上逐项讨论。",
    "评审会从上一班的交接记录开始。由一位同事概述本次范围，其余人员按各自负责的环节补充。凡是临时加入的内容，重新说明影响范围和验证方式。会后将结论整理成当班人员能够照着执行的顺序，把需要口头确认的事项也写下来，以便事后核实当时的判断依据。",
    "放行核对（Release Readiness Policy）",
    clause,
    "拿到确认记录后，值班同事先向首批用户开放，再用普通账号检查入口和主要操作。记录放行时间时，也记下当前使用的版本号和实际开放比例。若有用户反馈异常，先问清看到问题的时间和页面，再回看同一时段的请求记录。",
    "首批观察结束，由发布负责人汇总用户反馈、错误记录和客服收到的问题。指标有波动时，先与发布前记录的正常范围对照，必要时暂停扩大范围。已经决定暂停的，把原因写入发布单，并在交接群里说明下一次检查时间。",
    "恢复旧版本后，安排一位未参与操作的同事重新走完主要流程。确认页面、数据和通知都已恢复，再把结果告诉受影响的人。仍需后续处理的数据单独登记，写清由谁跟进，避免工单关闭后遗漏。",
    "发布后的第一个工作日，负责人回看完整记录，整理当时花费时间最长的检查，以及文档里写得不够明确的地方。把可复用的改进写回手册，在下一次评审前请值班人员试读，并保留这一次的原始记录。",
  ].join("\n\n");
  const { thread, sourceId, documentId } = await createThread(request, content);
  const base = `${api}/threads/${thread.id}`;
  const run = async (data: Record<string, unknown>) => {
    const created = await request.post(base + "/runs", { headers, data });
    expect(created.status(), await created.text()).toBe(202);
    return runEvents(request, (await created.json() as Run).id);
  };
  const events = await run({ input: "请检索知识库，核对发布前需要完成哪些检查。" });
  expect(events).toEqual(expect.arrayContaining([expect.objectContaining({
    type: "tool.completed", payload: expect.objectContaining({ tool: "knowledge.search", status: "succeeded" }),
  })]));
  const citation = events.find(event => event.type === "citation.created" && event.payload.snippet?.includes(clause));
  expect(citation, "the search returned the release approval clause").toBeDefined();
  const { metadata, locator, snippet } = citation!.payload;
  expect(metadata).toMatchObject({ source_id: sourceId, document_id: documentId, kind: "knowledge", chunk_scheme: "contiguous-v1" });
  expect(metadata.chunk_index).toBeGreaterThan(0);
  expect(locator).toBe(`knowledge://${sourceId}/${documentId}#chunk-${metadata.chunk_index}`);
  expect(content.split(clause)).toHaveLength(2);
  const pointer = { run_id: citation!.run_id, event_id: citation!.id };
  await run({ input: "请依据选中的记录复核发布事项。", citation_references: [pointer] });
  await page.addInitScript(language => localStorage.setItem("alcuin-locale", language), zh ? "zh" : "en");
  await page.goto("/studio?thread=" + thread.id);
  const snapshot = page.locator(".conversation-turn").last().locator(".citation-snapshot");
  await snapshot.locator("summary").click();
  const launch = snapshot.getByRole("button", { name: zh ? "查看首次检索" : "View original retrieval" });
  const dialog = page.getByRole("dialog", { name: zh ? "首次检索" : "Original retrieval", exact: true });
  const read = dialog.getByRole("button", { name: zh ? "阅读上下文" : "Read in context", exact: true });
  await launch.click();
  const passageUrl = base + "/citation-passage";
  await page.route(passageUrl, route => route.fulfill({ status: 503, json: { detail: "Temporary interruption" } }), { times: 1 });
  await read.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.locator("blockquote").first()).toHaveText(snippet);
  const response = page.waitForResponse(r => r.url() === passageUrl && r.request().method() === "POST");
  await dialog.getByRole("button", { name: zh ? /重试/ : /Retry/i }).click();
  const result = await response;
  expect(result.status()).toBe(200);
  const { before, excerpt, after } = await result.json() as { before: string; excerpt: string; after: string };
  expect(before.trim()).not.toBe("");
  expect(after.trim()).not.toBe("");
  expect(excerpt).toBe(snippet);
  expect(content).toContain(before + excerpt + after);
  const mark = dialog.locator("mark");
  await expect(mark).toHaveText(excerpt);
  expect(await mark.evaluate(el => el.parentElement?.textContent)).toContain(before + excerpt + after);
  await mark.evaluate(async el => {
    const animations: Animation[] = [];
    for (let ancestor: Element | null = el; ancestor; ancestor = ancestor.parentElement) {
      animations.push(...ancestor.getAnimations());
    }
    await Promise.all(animations.map(animation => animation.finished));
  });
  await expect.poll(() => mark.evaluate(el => {
    const line = el.getClientRects()[0];
    const reader = el.closest(".citation-origin-content")!.getBoundingClientRect();
    const heading = el.closest(".citation-passage")!.querySelector("dt")!.getBoundingClientRect();
    const readingTop = Math.max(reader.top, heading.bottom, 0);
    if (!line || line.top < readingTop || line.bottom > (readingTop + Math.min(reader.bottom, innerHeight)) / 2) return false;
    return el.contains(document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2));
  })).toBe(true);
  await page.screenshot({ path: info.outputPath("knowledge-excerpt-in-context.png"), scale: "css" });

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await launch.click();
  await page.route(passageUrl, route => route.fulfill({ status: 422, json: { detail: {
    code: "citation_passage_unavailable", message: "The recorded excerpt could not be located in its original document.",
  } } }), { times: 1 });
  const unavailable = page.waitForResponse(r => r.url() === passageUrl && r.status() === 422);
  await read.click();
  await unavailable;
  await expect(dialog.getByRole("status")).toContainText(zh ? "无法在原文中定位" : "could not be located in the document");
  await expect(dialog.locator("mark")).toHaveCount(0);
  await expect(dialog.locator("blockquote").first()).toHaveText(snippet);
  await expect(dialog.getByRole("button", { name: zh ? /重试/ : /Retry/i })).toHaveCount(0);

  // A reader can return to the original question while a slow passage is loading.
  const toggle = dialog.getByRole("button", { name: zh ? "收起上下文" : "Hide context", exact: true });
  await toggle.click();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(passageUrl, async route => { await gate; await route.continue(); }, { times: 1 });
  const requested = page.waitForRequest(req => req.url() === passageUrl && req.method() === "POST");
  await read.click();
  await requested;
  const reader = dialog.locator(".citation-origin-content");
  try {
    await toggle.press("Home");
    await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(0);
  } finally {
    release();
  }
  await expect(mark).toHaveText(excerpt);
  await expect(dialog.locator(".citation-origin-question")).toBeInViewport();
  await expect.poll(() => reader.evaluate(el => el.scrollTop)).toBe(0);
});
