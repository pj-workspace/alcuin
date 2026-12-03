import { expect, test } from "@playwright/test";

test("the server-rendered sidebar leaves a phone conversation unobstructed before hydration", async ({ browser, isMobile, baseURL }) => {
  const page = await browser.newPage({
    baseURL, javaScriptEnabled: false, viewport: { width: isMobile ? 390 : 1280, height: 800 },
  });
  try {
    await page.goto("/studio?thread=new");
    const sidebar = page.locator("#workbench-sidebar");
    await expect(sidebar).toHaveCount(1);
    if (isMobile) await expect(sidebar).toBeHidden();
    else await expect(sidebar).toBeVisible();
    await expect(page.locator(".sidebar-backdrop")).toBeHidden();
  } finally {
    await page.close();
  }
});

test("home opens an editable new conversation before creating a thread", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  const createdThreads: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/v1/threads") {
      createdThreads.push(request.url());
    }
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/studio\?thread=new$/);
  const input = page.getByRole("textbox", { name: "Message input" });
  const starters = page.getByRole("group", { name: "Conversation starters" });
  const heading = page.getByRole("heading", { name: "What would you like to do?" });
  await expect(heading).toBeVisible();
  await expect(page.locator(".conversation-header h1")).toHaveCount(0);
  const initialInputY = (await input.boundingBox())!.y;
  await starters.getByRole("button").first().click();
  await expect(input).toBeFocused();
  await expect(input).not.toHaveValue("");
  await expect(starters).toBeHidden();
  expect(Math.abs((await input.boundingBox())!.y - initialInputY)).toBeLessThan(3);
  expect(createdThreads).toHaveLength(0);
  await input.fill("Find the active incident");
  await input.press("Enter");
  await expect(page).toHaveURL(/thread=thr_/);
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record", { timeout: 15_000 });
  await expect(heading).toBeHidden();
  expect(createdThreads).toHaveLength(1);
  if (isMobile) await page.getByRole("button", { name: "Toggle sidebar" }).first().click();
  const tools = page.getByRole("button", { name: "Workspace tools" });
  await expect(tools).toHaveAttribute("aria-expanded", "false");
  await tools.click();
  await expect(page.getByRole("link", { name: "Assistants", exact: true })).toBeVisible();
});

test("a plan suggestion opens an editable plan without creating a proposal", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const agent of data.agents) agent.definition.starter_prompts = [];
    await route.fulfill({ response, json: data });
  });
  const requests: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST") requests.push(new URL(request.url()).pathname);
  });
  await page.goto("/");
  await page.getByRole("button", { name: "制定计划" }).click();
  await expect(page.getByRole("button", { name: "退出计划模式", exact: true })).toBeVisible();
  const input = page.getByRole("textbox", { name: "消息输入" });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(/可执行的步骤/);
  expect(requests.filter(path => path.startsWith("/v1/threads") || path.includes("proposal"))).toEqual([]);
});

test("Studio navigation shares the phone tab row and leaves the desktop conversation header at the top", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  const sidebar = page.locator("#workbench-sidebar");
  const toggle = page.locator("header").getByRole("button", { name: "Toggle sidebar", exact: true });
  const search = page.getByRole("button", { name: "Search or jump to", exact: true });
  const dialog = page.getByRole("dialog", { name: "Search workspace" });
  await expect(page.getByRole("textbox", { name: "Message input" })).toBeVisible();
  if (isMobile) {
    const tabs = page.getByRole("tablist", { name: "Studio panel" });
    await expect(tabs).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Toggle theme" })).toBeHidden();
    await expect(page.getByRole("button", { name: "Switch to Chinese" })).toBeHidden();
    const add = page.getByRole("button", { name: "Add content and tools", exact: true });
    await add.tap();
    await page.getByRole("group", { name: "Add content and tools" }).getByRole("button", { name: "Context", exact: true }).tap();
    await expect(tabs.getByRole("tab", { name: "Canvas" })).toHaveAttribute("aria-selected", "true");
    await tabs.getByRole("tab", { name: "Chat" }).tap();
    await expect(add).toBeFocused();
    await expect(tabs).toHaveCount(0);
  } else {
    const header = page.locator(".conversation-header");
    expect((await header.boundingBox())!.y).toBe(0);
    await expect(header.getByRole("button", { name: "Open canvas" })).toHaveCount(0);
    await expect(sidebar.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    await toggle.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar.getByRole("button", { name: "Start new chat" })).toBeVisible();
  }
  await search.click();
  const searchInput = dialog.getByRole("combobox");
  await expect(searchInput).toBeFocused();
  const assistantPage = dialog.getByRole("option", { name: "Assistants", exact: true });
  await expect(assistantPage).toHaveCount(0);
  await searchInput.fill("Assistants");
  await expect(assistantPage).toBeVisible();
  await dialog.getByRole("combobox").press("Escape");
  await expect(search).toBeFocused();
  if (isMobile) await toggle.tap();
  await expect(page.getByRole("button", { name: "Toggle theme" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Switch to Chinese" })).toBeVisible();
  if (isMobile) await toggle.tap();
});

test("direct Studio and New chat use the default assistant after a custom assistant conversation", async ({ page, isMobile }) => {
  await page.addInitScript(() => {
    localStorage.setItem("alcuin-locale", "en");
    localStorage.setItem("alcuin-agent-id", "agt_custom_entry");
    localStorage.setItem("alcuin-thread-id:agt_custom_entry", "thr_custom_entry");
  });
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json();
    const original = data.agents.find((agent: { is_chat_default?: boolean }) => agent.is_chat_default);
    const custom = { ...original, id: "agt_custom_entry", name: "Editorial assistant", is_chat_default: false,
      definition: { ...original.definition, starter_prompts: ["Resume editorial review"] } };
    const general = { ...original, definition: { ...original.definition, starter_prompts: ["Explore a new topic"] } };
    const thread = { id: "thr_custom_entry", agent_id: custom.id, workspace_id: data.workspace.id,
      title: "Editorial history", agent_version_id: custom.current_version_id, context: {}, created_at: custom.created_at };
    await route.fulfill({ response, json: { ...data, agents: [custom, general], threads: [thread] } });
  });
  await page.goto("/studio");
  await expect(page).toHaveURL(/\/studio\?thread=new$/);
  await expect(page.getByRole("button", { name: "Draft a document" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Explore a new topic" })).toHaveCount(0);
  await page.goto("/studio?thread=new&agent=agt_custom_entry");
  await expect(page.getByRole("button", { name: "Resume editorial review" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Editorial assistant" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Resume editorial review" })).toBeVisible();
  if (isMobile) await page.locator("header").getByRole("button", { name: "Toggle sidebar" }).first().click();
  await page.getByRole("button", { name: "Start new chat" }).click();
  await expect(page).toHaveURL(/\/studio\?thread=new$/);
  await expect(page.getByRole("button", { name: "Draft a document" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Explore a new topic" })).toHaveCount(0);
});

test("an unmarked legacy assistant list resolves the workspace default before chatting", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  let ensured = 0;
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json();
    delete data.default_chat_preview;
    for (const agent of data.agents) delete agent.is_chat_default;
    await route.fulfill({ response, json: data });
  });
  await page.route("**/v1/studio/chat-agent", async route => {
    ensured++;
    const response = await route.fetch();
    const assistant = await response.json();
    delete assistant.is_chat_default;
    await route.fulfill({ response, json: assistant });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "What would you like to do?" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Draft a document" })).toBeVisible();
  expect(ensured).toBeGreaterThan(0);
});

test("home shortcuts open a real file or web query, and the canvas explains a finished turn", async ({ page, isMobile }, info) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "zh"));
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json();
    for (const agent of data.agents) agent.definition.starter_prompts = [];
    await route.fulfill({ response, json: data });
  });
  const sent: string[] = [];
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() === "POST" && (path === "/v1/threads" || /\/runs$/.test(path))) sent.push(path);
  });
  await page.goto("/");
  const home = page.getByRole("group", { name: "从这里开始" });
  await expect(home).toBeVisible();
  await expect(home.getByRole("button")).toHaveCount(4);
  await expect(home.getByRole("button", { name: "起草文稿" })).toBeVisible();
  await expect(page.getByRole("button", { name: "新建助手" })).toBeHidden();
  await page.screenshot({ path: info.outputPath("chat-home.png"), animations: "disabled" });
  await home.getByRole("button", { name: "查找资料" }).click();
  const search = page.getByRole("textbox", { name: "网页搜索关键词" });
  await expect(search).toBeFocused();
  await search.fill("资料出处");
  await search.press("Escape");
  await expect(home).toBeVisible();
  const [file] = await Promise.all([page.waitForEvent("filechooser"), home.getByRole("button", { name: "读一份文件" }).click()]);
  await file.setFiles({ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("# Meeting notes") });
  const remove = page.getByRole("button", { name: /移除.*notes.md/ });
  await expect(remove).toBeVisible();
  await remove.click();
  await expect(home).toBeVisible();
  expect(sent).toEqual([]);
  const input = page.getByRole("textbox", { name: "消息输入" });
  await input.fill("Find the active incident");
  await input.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record", { timeout: 15_000 });
  await expect(page.locator(".studio-composer .stop-button")).toBeHidden();
  await expect(page.getByRole("button", { name: "查看 1 个来源", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("chat-answer.png"), animations: "disabled" });
  if (isMobile) await page.getByRole("tab", { name: "画布", exact: true }).click();
  else if (await page.getByRole("button", { name: "打开画布", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "打开画布", exact: true }).click();
  }
  await page.getByRole("tab", { name: "执行过程" }).click();
  const activity = page.getByRole("list", { name: "本轮执行过程" });
  await expect(activity).toBeVisible();
  const completed = activity.locator("li").filter({ hasText: "完成这次回复" });
  await expect(completed.locator("code")).toBeHidden();
  await completed.locator("summary").click();
  await expect(completed.locator("code")).toContainText(/run\.completed · #\d+/);
  await page.screenshot({ path: info.outputPath("chat-activity.png"), animations: "disabled" });
});

test("temporary workspace failures can be retried without losing an open conversation", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  let available = false;
  await page.route("**/v1/bootstrap", route => available ? route.continue() : route.fulfill({ status: 503, body: "unavailable" }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Couldn’t open your chats" })).toBeVisible();
  available = true;
  await page.getByRole("button", { name: "Try again" }).click();
  const input = page.getByRole("textbox", { name: "Message input" });
  await expect(input).toBeVisible();
  available = false;
  await input.fill("Find the active incident");
  await input.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record", { timeout: 15_000 });
  await input.fill("A follow-up I haven’t sent");
  const url = page.url();
  if (isMobile) await page.locator("header").getByRole("button", { name: "Toggle sidebar" }).first().click();
  const retry = page.locator("#workbench-sidebar").getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  available = true;
  await retry.click();
  await expect(retry).toBeHidden();
  if (isMobile) await page.locator("header").getByRole("button", { name: "Toggle sidebar" }).first().click();
  await expect(page).toHaveURL(url);
  await expect(input).toHaveValue("A follow-up I haven’t sent");
});

test("a first-time workspace can send a message from home without assistant setup", async ({ page, request }, info) => {
  const workspace = `ws_first_chat_${info.project.name}`;
  const headers = { "x-alcuin-workspace": workspace };
  const api = "http://localhost:8100/v1";
  const before = await request.get(`${api}/bootstrap`, { headers });
  expect(before.ok()).toBe(true);
  expect((await before.json()).agents).toEqual([]);
  const posts: string[] = [];
  await page.route(`${api}/**`, route => {
    const req = route.request();
    if (req.method() === "POST") posts.push(new URL(req.url()).pathname);
    return route.continue({ headers: { ...req.headers(), ...headers } });
  });
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Message input" });
  await expect(input).toBeVisible();
  expect(posts).toEqual([]);
  await input.fill("Hello from a new workspace");
  await page.goto("/agents");
  await expect(page.getByRole("button", { name: "Customize Alcuin" })).toBeVisible();
  await page.goto("/studio?thread=new");
  await expect(input).toHaveValue("Hello from a new workspace");
  const untouched = await (await request.get(`${api}/bootstrap`, { headers })).json();
  expect(untouched.agents).toEqual([]);
  expect(untouched.threads).toEqual([]);
  expect(posts).toEqual([]);
  await input.press("Enter");
  await expect(page).toHaveURL(/thread=thr_/);
  await expect(page.locator(".assistant-output")).toHaveText(/\S/, { timeout: 15_000 });
  const after = await request.get(`${api}/bootstrap`, { headers });
  const data = await after.json();
  expect(data.agents).toHaveLength(1);
  expect(data.agents[0].is_chat_default).toBe(true);
  expect(data.agents[0].id).toBe(untouched.default_chat_preview.id);
  expect(posts).not.toContain("/v1/studio/chat-agent");
  expect(data.threads.map((row: { agent_id: string }) => row.agent_id)).toEqual([data.agents[0].id]);
  expect(posts).not.toContain("/v1/agents");
  expect(posts.filter(path => path.endsWith("/publish"))).toEqual([]);
});

test("home resumes the conversation actually opened on this device and hides the shortcut while composing", async ({ page, isMobile }) => {
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "Message input" });
  const resume = page.getByRole("link", { name: /Resume last chat/ });
  await expect(input).toBeVisible();
  await expect(resume).toHaveCount(0);
  await input.fill("Find the active incident");
  await input.press("Enter");
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record");
  const previous = new URL(page.url()).searchParams.get("thread")!;
  if (isMobile) await page.locator("header").getByRole("button", { name: "Toggle sidebar" }).first().click();
  await page.getByRole("button", { name: "Start new chat", exact: true }).click();
  await expect(page).toHaveURL(/thread=new$/);
  await expect(resume).toHaveAttribute("href", `/studio?thread=${previous}`);
  await page.reload();
  await expect(resume).toBeVisible();
  await input.fill("An unsent new task");
  await expect(resume).toBeHidden();
  await input.fill("");
  await resume.click();
  await expect(page).toHaveURL(new RegExp(`thread=${previous}$`));
  await expect(page.locator(".assistant-output")).toContainText("I reviewed the current record");
});
