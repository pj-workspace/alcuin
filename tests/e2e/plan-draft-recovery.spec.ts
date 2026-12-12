import { expect, test, type Page } from "@playwright/test";
import type { Task, TaskCreate } from "../../packages/contracts/src/platform";

const goal = "为社区读书会准备一页活动简报";
const manual = "确认本期书目和活动安排";
const instruction = "写简报前先核对来源，最后列出引用。不需要海报。";
const plans = (page: Page) => page.evaluate(() =>
  Object.keys(sessionStorage).filter(key => key.startsWith("alcuin:plan:v1:")).map(key => sessionStorage.getItem(key)!));

async function start(page: Page, phone: boolean) {
  const calls: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && /\/(task-plan-proposals|tasks|commands)$/.test(request.url())) {
      calls.push(request.url().split("/").at(-1)!);
    }
  });
  await page.addInitScript(dark => {
    localStorage.setItem("alcuin-locale", "zh");
    localStorage.setItem("alcuin-theme", dark ? "dark" : "light");
  }, phone);
  await page.goto("/studio?thread=new");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const panel = page.getByRole("region", { name: "任务计划预览" });
  const parked = page.getByRole("region", { name: "上次的计划" });
  const first = panel.getByRole("textbox", { name: "步骤标题 1", exact: true });
  const input = page.getByRole("textbox", { name: "消息输入", exact: true });
  await click("添加内容与工具");
  await click("先做计划");
  await input.fill(goal);
  await click("生成任务计划");
  await expect(first).toHaveValue("梳理活动信息");
  await first.fill(manual);
  const saved = () => expect(panel.getByText("草稿已存至此标签页")).toBeVisible();
  await saved();
  const thread = new URL(page.url()).searchParams.get("thread");
  expect(thread).toMatch(/^thr_/);
  const tasks = async () => (await page.request.get("http://localhost:8100/v1/tasks?thread_id=" + thread,
    { headers: { "X-Alcuin-Workspace": "ws_demo" } })).json() as Promise<Task[]>;
  return { calls, panel, parked, first, input, click, saved, tasks };
}

test("return to a preview, undo an accepted change and keep a different chat draft", async ({ page }, info) => {
  const { calls, panel, parked, first, input, click, saved, tasks } = await start(page, info.project.name === "mobile");
  await click("请 AI 调整");
  await panel.getByRole("textbox", { name: "想怎么调整计划？" }).fill(instruction);
  await click("预览调整");
  await expect(panel.locator('[data-change="added"]')).toContainText("核对信息来源");
  await saved();
  expect(await plans(page)).toEqual([expect.stringMatching(/^e1\./)]);
  expect((await plans(page))[0]).not.toContain(manual);
  await page.reload();
  await expect(parked).toContainText("计划调整待查看");
  await expect(parked).toContainText(goal);
  if (info.project.name === "chromium") {
    const row = page.locator(".thread-row.active");
    await expect(row.locator(".thread-title")).toHaveText(goal);
    await expect(row.locator(".sidebar-draft-marker")).toHaveText("计划");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(goal);
  }
  await expect(panel).toBeHidden();
  await click("继续编辑");
  await expect(panel.locator('[data-change="removed"]')).toContainText("准备海报文案");
  await click("应用调整");
  await expect(first).toHaveValue(manual);
  await saved();
  await click("稍后继续");
  await expect(input).toHaveValue("");
  await input.fill("这条聊天草稿不能被计划覆盖");
  const original = page.url();
  await page.goto("/studio?thread=new");
  await expect(input).toBeVisible();
  await expect(parked).toBeHidden();
  await page.goto(original);
  await expect(parked).toBeInViewport();
  expect(await parked.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await click("继续编辑");
  await expect(first).toHaveValue(manual);
  await click("撤销调整");
  await expect(panel.getByRole("textbox", { name: "步骤标题 3" })).toHaveValue("准备海报文案");
  await click("关闭计划");
  await expect(input).toHaveValue("这条聊天草稿不能被计划覆盖");
  await click("删除计划草稿");
  await click("保留");
  await click("删除计划草稿");
  await click("确认删除");
  await expect(parked).toBeHidden();
  expect(await plans(page)).toEqual([]);
  expect(await tasks()).toEqual([]);
  expect(calls).toEqual(["task-plan-proposals", "task-plan-proposals"]);
});

test("an interrupted confirmation finds the existing task without submitting or starting it again", async ({ page }, info) => {
  const { calls, parked, click, tasks } = await start(page, info.project.name === "mobile");
  await page.route("**/v1/threads/*/tasks", async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    await route.abort("connectionreset");
  });
  await click("确认并执行");
  await expect(parked).toContainText("提交结果待核对");
  await page.reload();
  await page.route("**/task-submissions/*", route => route.abort("connectionreset"), { times: 1 });
  await click("核对提交");
  await expect(page.getByText("暂时无法核对，草稿已保留。")).toBeVisible();
  await expect(parked).toContainText("提交结果待核对");
  await click("核对提交");
  await expect(parked).toBeHidden();
  await expect(page.locator(".task-canvas").getByRole("button", { name: "开始", exact: true })).toBeVisible();
  expect(await plans(page)).toEqual([]);
  const list = await tasks();
  expect(list).toHaveLength(1);
  expect(list[0].status).toBe("ready");
  expect(list[0].plan.steps[0].title).toBe(manual);
  expect(calls).toEqual(["task-plan-proposals", "tasks"]);
});

test("if the request never arrived, verify first and confirm again with the same ID", async ({ page }, info) => {
  const { calls, first, click, tasks } = await start(page, info.project.name === "mobile");
  const attempts: TaskCreate[] = [];
  await page.route("**/v1/threads/*/tasks", async route => {
    attempts.push(route.request().postDataJSON());
    if (attempts.length === 1) await route.abort("connectionreset");
    else await route.continue();
  });
  await click("确认并执行");
  await click("核对提交");
  await expect(first).toHaveValue(manual);
  expect(await tasks()).toEqual([]);
  await click("确认并执行");
  await expect.poll(() => calls).toEqual(["task-plan-proposals", "tasks", "tasks", "commands"]);
  expect(attempts[0].submission_id).toBeTruthy();
  expect(attempts[0]).toEqual(attempts[1]);
  expect(await plans(page)).toEqual([]);
  expect(await tasks()).toHaveLength(1);
});

test("sensitive edits are memory only, including when parked", async ({ page }, info) => {
  const { panel, first, parked, click } = await start(page, info.project.name === "mobile");
  await first.fill("密码：示例占位");
  await expect(panel.getByText("仅本页保留，刷新会丢失")).toBeVisible();
  expect(await plans(page)).toEqual([]);
  await click("稍后继续");
  await expect(parked).toContainText("刷新后丢失");
  await click("继续编辑");
  await expect(first).toHaveValue("密码：示例占位");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "消息输入", exact: true })).toBeVisible();
  await expect(parked).toBeHidden();
});

test("an interrupted adjustment returns as a request, never as an automatic retry", async ({ page }, info) => {
  const { calls, panel, click, tasks } = await start(page, info.project.name === "mobile");
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/task-plan-proposals", async route => {
    await hold;
    await route.abort().catch(() => undefined);
  });
  await click("请 AI 调整");
  const input = panel.getByRole("textbox", { name: "想怎么调整计划？" });
  await input.fill(instruction);
  try {
    await click("预览调整");
    await expect(panel.getByRole("button", { name: "停止调整" })).toBeVisible();
    await expect.poll(() => calls.length).toBe(2);
    await click("稍后继续");
  } finally { release(); }
  await page.reload();
  await click("继续编辑");
  await expect(input).toHaveValue(instruction);
  await expect(panel.getByRole("button", { name: "预览调整" })).toBeEnabled();
  expect(calls).toEqual(["task-plan-proposals", "task-plan-proposals"]);
  expect(await tasks()).toEqual([]);
});
