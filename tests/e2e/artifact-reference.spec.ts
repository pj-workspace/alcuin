import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type { ArtifactReferenceMessagePart, ArtifactResource, Run, Thread } from "../../packages/contracts/src/index";

const api = "http://localhost:8100";
const headers = { "X-Alcuin-Workspace": "ws_demo" };

test("canvas draft survives closing and reload, reviews conflicts without losing edits", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const { thread, artifact } = await createDocument(request);
  await setup(page, thread, "en");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openDocument(page, artifact, "en");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Content", exact: true });
  const draft = `My unsaved work ${randomUUID()}`;
  await editor.fill(draft);
  await page.getByRole("button", { name: "Keep draft and close", exact: true }).click();
  const banner = page.locator(".artifact-draft-banner");
  await expect(banner).toContainText("Unsaved draft");
  await expect(banner).toHaveCSS("animation-name", "artifact-draft-arrive");
  page.on("dialog", (dialog) => dialog.accept());
  await page.reload();
  await expect(page.getByRole("tab", { name: artifact.title, exact: true, includeHidden: true })).toHaveAccessibleDescription("Unsaved draft");
  if (await page.evaluate(() => matchMedia("(max-width: 820px)").matches)) await page.locator("#mobile-canvas-tab").click();
  else await expect(async () => {
    if (await page.locator("#studio-canvas-panel").getAttribute("aria-hidden") !== "false") {
      const open = page.getByRole("button", { name: "Open canvas", exact: true });
      if (await open.isVisible()) await open.click({ timeout: 500 });
    }
    await expect(page.locator("#studio-canvas-panel")).toHaveAttribute("aria-hidden", "false", { timeout: 500 });
  }).toPass({ timeout: 10_000 });
  await expect(page.locator("#canvas-tab-artifact")).toBeInViewport({ ratio: 1 });
  await page.locator("#canvas-tab-artifact").click();
  await page.getByRole("button", { name: "Resume editing", exact: true }).click();
  await expect(editor).toHaveValue(draft);
  await patchDocument(request, artifact, "Newer remote content");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator(".artifact-conflict-review")).toBeVisible();
  await expect(editor).toHaveValue(draft);
  await page.getByText("Review saved content", { exact: true }).click();
  await expect(page.locator(".artifact-conflict-content pre")).toHaveText("Newer remote content");
  await expect.poll(() => page.locator(".artifact-conflict-review details").evaluate((element) => element.getAnimations({ subtree: true }).filter((animation) => animation.playState === "running").length)).toBe(0);
  await page.getByRole("button", { name: "Keep draft and continue", exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("draft-conflict.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Keep draft and continue", exact: true }).click();
  await expect(editor).toHaveValue(draft);
  expect(await (await request.get(`${api}/v1/artifacts/${artifact.id}`, { headers })).json()).toMatchObject({ content: "Newer remote content" });
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  expect(await (await request.get(`${api}/v1/artifacts/${artifact.id}`, { headers })).json()).toMatchObject({ content: draft });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await editor.fill("Deliberately discarded edit");
  await page.getByRole("button", { name: "Keep draft and close", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  await expect(banner).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(editor).toHaveValue(draft);
});
type Locale = "en" | "zh";
type ThreadDetail = { messages: Array<{ id: string; role: string; parts: Array<{ type: string } & Partial<ArtifactReferenceMessagePart>> }>; runs: Run[] };

async function readThread(request: APIRequestContext, id: string): Promise<ThreadDetail> {
  const response = await request.get(`${api}/v1/threads/${id}`, { headers });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function createThread(request: APIRequestContext, title: string): Promise<Thread> {
  const response = await request.post(`${api}/v1/threads`, { headers, data: { agent_id: "agt_operations", title, context: {} } });
  expect(response.status()).toBe(201);
  return response.json();
}

async function createDocument(request: APIRequestContext) {
  const thread = await createThread(request, `Document reference ${randomUUID()}`);
  // This marker selects a deterministic response from the local provider fixture.
  // The API, runtime artifact parser, persistence and version checks remain real.
  const response = await request.post(`${api}/v1/threads/${thread.id}/runs`, {
    headers, data: { input: "Create a document [artifact-reference-fixture]" },
  });
  expect(response.status()).toBe(202);
  const run = await response.json() as Run;
  await expect.poll(async () => {
    const snapshot = await request.get(`${api}/v1/runs/${run.id}`, { headers });
    expect(snapshot.ok()).toBe(true);
    return (await snapshot.json() as Run).status;
  }, { timeout: 20_000 }).toBe("completed");
  const resources = await request.get(`${api}/v1/threads/${thread.id}/artifacts`, { headers });
  expect(resources.ok()).toBe(true);
  const artifacts = await resources.json() as ArtifactResource[];
  expect(artifacts).toHaveLength(1);
  return { thread, artifact: artifacts[0]! };
}

async function setup(page: Page, thread: Thread, locale: Locale) {
  await page.addInitScript((language) => {
    localStorage.setItem("alcuin-locale", language);
    localStorage.setItem("alcuin-theme", "dark");
  }, locale);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/studio?thread=${thread.id}`);
  await expect(page.locator(".sidebar-footer")).toHaveAttribute("data-state", "connected");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByRole("textbox", { name: locale === "zh" ? "消息输入" : "Message input", exact: true })).toBeVisible();
}

async function openDocument(page: Page, artifact: ArtifactResource, locale: Locale) {
  // Wait for resource hydration first: it can open the canvas automatically.
  // A one-shot isVisible check before hydration races the Open → Close toggle.
  await expect(page.getByRole("tab", { name: artifact.title, exact: true, includeHidden: true })).toHaveCount(1);
  const canvas = page.locator("#studio-canvas-panel");
  if (await page.evaluate(() => matchMedia("(max-width: 820px)").matches)) {
    await page.locator("#mobile-canvas-tab").click();
  } else {
    await expect(async () => {
      if (await canvas.getAttribute("aria-hidden") !== "false") {
        const open = page.getByRole("button", { name: locale === "zh" ? "打开画布" : "Open canvas", exact: true });
        if (await open.isVisible()) await open.click({ timeout: 500 });
      }
      await expect(canvas).toHaveAttribute("aria-hidden", "false", { timeout: 500 });
    }).toPass({ timeout: 10_000 });
  }
  await expect(canvas).toHaveAttribute("aria-hidden", "false");
  await expect(canvas).not.toHaveAttribute("inert", "");
  await expect(canvas).toBeVisible();
  await expect(canvas).toBeInViewport();
  const artifactTab = canvas.locator("#canvas-tab-artifact");
  await expect(artifactTab).toBeInViewport({ ratio: 1 });
  await artifactTab.click({ timeout: 5_000 });
  await canvas.getByRole("tab", { name: artifact.title, exact: true }).click({ timeout: 5_000 });
  const document = canvas.locator(".artifact-document");
  await expect(document).toBeVisible();
  await expect(document.locator(":scope > h2")).toHaveText(artifact.title);
  // Measure the content's position, not its total paper-like height: a short
  // document may intentionally have blank space below its content. The CTA
  // must not stretch into a full-height grid row above the actual document.
  // Compare normal-flow siblings: the sticky toolbar can legitimately overlap
  // the document after saving an editor that scrolled the canvas panel.
  await expect(async () => {
    const geometry = await canvas.evaluate((element) => {
      const action = element.querySelector(".artifact-use-button")?.getBoundingClientRect();
      const document = element.querySelector(".artifact-document")?.getBoundingClientRect();
      const heading = element.querySelector(".artifact-document > h2")?.getBoundingClientRect();
      if (!action || !document || !heading) return null;
      return {
        canvasScrollTop: element.querySelector("#canvas-panel-artifact")?.scrollTop,
        actionHeight: action.height,
        actionBottom: action.bottom,
        documentTop: document.top,
        documentGap: document.top - action.bottom,
        headingInset: heading.top - document.top,
      };
    });
    const diagnostic = `Artifact layout geometry: ${JSON.stringify(geometry)}`;
    expect(geometry, diagnostic).not.toBeNull();
    expect(geometry!.actionHeight, diagnostic).toBeGreaterThan(0);
    expect(geometry!.actionHeight, diagnostic).toBeLessThanOrEqual(64);
    expect(geometry!.documentGap, diagnostic).toBeGreaterThanOrEqual(0);
    expect(geometry!.documentGap, diagnostic).toBeLessThanOrEqual(32);
    expect(geometry!.headingInset, diagnostic).toBeGreaterThanOrEqual(0);
    expect(geometry!.headingInset, diagnostic).toBeLessThanOrEqual(120);
  }).toPass({ timeout: 5_000 });
}

async function attachDocument(page: Page, artifact: ArtifactResource, locale: Locale) {
  await openDocument(page, artifact, locale);
  await page.getByRole("button", { name: locale === "zh" ? "基于此文档继续" : "Use in conversation", exact: true }).click();
  await expect(page.locator(".conversation-pane")).toBeVisible();
  await expect(page.getByTestId("composer-artifact-reference")).toContainText(artifact.title);
}

async function patchDocument(request: APIRequestContext, artifact: ArtifactResource, content: string): Promise<ArtifactResource> {
  const response = await request.patch(`${api}/v1/artifacts/${artifact.id}`, {
    headers, data: { expected_version: artifact.version, title: artifact.title, content },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

for (const locale of ["en", "zh"] as const) {
  test(`document quick actions prepare an editable message before sending (${locale})`, async ({ page, request }) => {
    test.setTimeout(60_000);
    const { thread, artifact } = await createDocument(request);
    await setup(page, thread, locale);
    const zh = locale === "zh";
    const composer = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
    const initialDraft = `Focus on the findings ${randomUUID()}`;
    await composer.fill(initialDraft);
    const group = page.getByRole("group", { name: zh ? "文档操作" : "Document actions", exact: true });
    await openDocument(page, artifact, locale);
    const more = group.getByRole("button", { name: zh ? "更多文档操作" : "More document actions", exact: true });
    const summary = group.getByRole("button", { name: zh ? "提炼摘要" : "Summarize", exact: true });
    await more.focus();
    await more.press("Enter");
    await expect(summary).toBeFocused();
    await summary.press("Escape");
    await expect(more).toBeFocused();
    await expect(summary).toHaveCount(0);
    await more.click();
    await summary.click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(zh ? /主旨/ : /Summarize the referenced document/);
    const summaryDraft = await composer.inputValue();
    expect(summaryDraft.startsWith(initialDraft + "\n\n")).toBe(true);

    await openDocument(page, artifact, locale);
    await more.click();
    await group.getByRole("button", { name: zh ? "检查论据" : "Check evidence", exact: true }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue(zh ? /证据缺口/ : /Review the evidence/);
    const combined = await composer.inputValue();
    expect(combined.startsWith(summaryDraft + "\n\n")).toBe(true);
    await expect(page.getByTestId("composer-artifact-reference")).toContainText(artifact.title);
    expect((await readThread(request, thread.id)).runs).toHaveLength(1);

    const instruction = combined + (zh ? "\n限三条。" : "\nUse three bullets.");
    await composer.fill(instruction);
    const sent = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${thread.id}/runs`) && response.request().method() === "POST");
    await composer.press("Enter");
    const response = await sent;
    expect(response.status()).toBe(202);
    expect(response.request().postDataJSON()).toMatchObject({
      input: instruction,
      artifact_references: [{ artifact_id: artifact.id, expected_version: artifact.version }],
    });
    const detail = await readThread(request, thread.id);
    const parts = detail.messages.filter((message) => message.role === "user").at(-1)?.parts;
    expect(parts).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "text", text: instruction }),
      expect.objectContaining({
        type: "artifact_reference", artifact_id: artifact.id, version: artifact.version,
        content: artifact.content, sha256: createHash("sha256").update(artifact.content).digest("hex"),
      }),
    ]));
  });

  test(`saved document reference sends its version and preserves the submitted snapshot (${locale})`, async ({ page, request }, testInfo) => {
    test.setTimeout(60_000);
    const { thread, artifact } = await createDocument(request);
    const savedContent = `# Saved document B\n\nUnique saved finding ${randomUUID()}.\n\n<em>This stays literal in the reference viewer.</em>`;
    await setup(page, thread, locale);
    await openDocument(page, artifact, locale);
    await page.getByRole("button", { name: locale === "zh" ? "编辑" : "Edit", exact: true }).click();
    const editor = page.getByRole("textbox", { name: locale === "zh" ? "内容" : "Content", exact: true });
    await expect(editor).toBeVisible();
    const attach = page.getByRole("button", { name: locale === "zh" ? "基于此文档继续" : "Use in conversation", exact: true });
    await expect(attach).toHaveCount(0);
    await editor.fill(savedContent);
    const saved = page.waitForResponse((response) => response.url().endsWith(`/v1/artifacts/${artifact.id}`) && response.request().method() === "PATCH");
    await page.getByRole("button", { name: locale === "zh" ? "保存" : "Save", exact: true }).click();
    const savedResponse = await saved;
    expect(savedResponse.ok()).toBe(true);
    const versionB = await savedResponse.json() as ArtifactResource;
    expect(versionB.content).toBe(savedContent);
    await attachDocument(page, versionB, locale);
    await expect(page.getByTestId("composer-artifact-reference")).toContainText(locale === "zh" ? "已保存的内容会随下一条消息发送，原文不会被覆盖。" : "Saved content will be sent with your next message. The original stays unchanged.");
    await expect(page.getByRole("group", { name: locale === "zh" ? "工作模式" : "Work mode" }).getByRole("button", { name: locale === "zh" ? "计划" : "Plan", exact: true })).toBeDisabled();
    const prompt = `Explain the saved finding ${randomUUID()}`;
    const composer = page.getByRole("textbox", { name: locale === "zh" ? "消息输入" : "Message input", exact: true });
    await composer.fill(prompt);
    const sent = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${thread.id}/runs`) && response.request().method() === "POST");
    const canonicalMessages = page.waitForResponse((response) => new URL(response.url()).pathname === `/v1/threads/${thread.id}/messages` && response.request().method() === "GET");
    await composer.press("Enter");
    const sentResponse = await sent;
    expect(sentResponse.status()).toBe(202);
    const payload = sentResponse.request().postDataJSON();
    expect(payload.input).toBe(prompt);
    expect(payload.artifact_references).toEqual([{ artifact_id: artifact.id, expected_version: versionB.version }]);
    expect(JSON.stringify(payload)).not.toContain(savedContent);
    await expect(page.getByTestId("composer-artifact-reference")).toHaveCount(0);
    const userSnapshot = (await readThread(request, thread.id)).messages
      .filter((message) => message.role === "user").flatMap((message) => message.parts)
      .find((part) => part.type === "artifact_reference");
    expect(userSnapshot).toMatchObject({
      artifact_id: artifact.id, version: versionB.version, title: artifact.title,
      content: savedContent, sha256: createHash("sha256").update(savedContent).digest("hex"),
    });
    // Accepted messages must replace the optimistic reference with the canonical
    // server snapshot, including its digest, without needing a page reload.
    expect((await canonicalMessages).ok()).toBe(true);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await page.getByTestId("message-artifact-reference").click();
    const acceptedDialog = page.getByRole("dialog", { name: artifact.title, exact: true });
    await expect(acceptedDialog.locator('code[title="SHA-256"]')).toHaveText(`SHA-256 · ${userSnapshot!.sha256}`);
    expect(await acceptedDialog.locator("pre").textContent()).toBe(savedContent);
    await page.keyboard.press("Escape");
    await expect(acceptedDialog).toHaveCount(0);
    const versionC = await patchDocument(request, versionB, `# Later document C\n\n${randomUUID()}`);
    await page.reload();
    await page.getByTestId("message-artifact-reference").click();
    const dialog = page.getByRole("dialog", { name: artifact.title, exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(locale === "zh" ? "引用的文档" : "Referenced document", { exact: true })).toBeVisible();
    expect(await dialog.locator("pre").textContent()).toBe(savedContent);
    await expect(dialog.locator("pre em")).toHaveCount(0);
    await expect(dialog).not.toContainText(versionC.content);
    await page.getByRole("button", { name: locale === "zh" ? "关闭文档引用" : "Close document reference", exact: true }).click();
    await expect(dialog).toBeHidden();
    const original = await request.get(`${api}/v1/artifacts/${artifact.id}`, { headers });
    expect(original.ok()).toBe(true);
    expect(await original.json()).toMatchObject({ id: artifact.id, content: versionC.content, version: versionC.version });
    expect((await readThread(request, thread.id)).messages.flatMap((message) => message.parts).find((part) => part.type === "artifact_reference")).toEqual(userSnapshot);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`document-reference-${locale}.png`), fullPage: true });
  });
}

test("stale references keep the draft, can be removed, and do not leak into another thread", async ({ page, request }) => {
  test.setTimeout(60_000);
  const { thread, artifact } = await createDocument(request);
  const other = await createThread(request, `Reference destination ${randomUUID()}`);
  await setup(page, thread, "en");
  await attachDocument(page, artifact, "en");
  await patchDocument(request, artifact, "# A newer saved document\n\nConcurrent change.");
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  const prompt = `Keep this unsent prompt ${randomUUID()}`;
  await composer.fill(prompt);
  const attempts: unknown[] = [];
  page.on("request", (outgoing) => {
    if (outgoing.url().endsWith(`/v1/threads/${thread.id}/runs`) && outgoing.method() === "POST") attempts.push(outgoing.postDataJSON());
  });
  const rejected = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${thread.id}/runs`) && response.request().method() === "POST");
  await composer.press("Enter");
  expect((await rejected).status()).toBe(409);
  await expect(composer).toHaveValue(prompt);
  await expect(page.getByTestId("composer-artifact-reference")).toContainText(artifact.title);
  await expect(page.getByText(/document changed.*attach.*again/i)).toBeVisible();
  expect((await readThread(request, thread.id)).runs).toHaveLength(1);
  await page.getByRole("button", { name: "Remove document reference", exact: true }).click();
  await expect(page.getByTestId("composer-artifact-reference")).toHaveCount(0);
  await expect(composer).toHaveValue(prompt);
  await attachDocument(page, artifact, "en");
  const destination = page.getByRole("button", { name: other.title, exact: true });
  if (!await destination.isVisible()) await page.getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
  await destination.click();
  await expect(page).toHaveURL(new RegExp(`thread=${other.id}`));
  await expect(page.getByTestId("composer-artifact-reference")).toHaveCount(0);
  await expect(composer).toHaveValue("");
  const nextRun = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${other.id}/runs`) && response.request().method() === "POST");
  await composer.fill("Describe the current workspace");
  await composer.press("Enter");
  const nextResponse = await nextRun;
  expect(nextResponse.status()).toBe(202);
  expect(nextResponse.request().postDataJSON().artifact_references ?? []).toEqual([]);
  expect((await readThread(request, other.id)).messages.flatMap((message) => message.parts).filter((part) => part.type === "artifact_reference")).toEqual([]);
  expect(attempts).toHaveLength(1);
});

test("a stale reference can be reattached at the refreshed version without reloading the page", async ({ page, request }) => {
  test.setTimeout(60_000);
  const { thread, artifact } = await createDocument(request);
  await setup(page, thread, "en");
  await attachDocument(page, artifact, "en");
  const latest = await patchDocument(request, artifact, `# Freshly saved version\n\n${randomUUID()}`);
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  const prompt = `Explain this saved version ${randomUUID()}`;
  await composer.fill(prompt);
  const rejected = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${thread.id}/runs`) && response.request().method() === "POST");
  await composer.press("Enter");
  expect((await rejected).status()).toBe(409);
  await expect(page.getByText("This document changed. Attach it again from the canvas before sending.", { exact: true })).toBeVisible();
  await expect(composer).toHaveValue(prompt);
  await expect(page.getByTestId("composer-artifact-reference")).toBeVisible();
  await openDocument(page, latest, "en");
  await expect(page.locator(".artifact-document")).toContainText("Freshly saved version");
  await page.getByRole("button", { name: "Use in conversation", exact: true }).click();
  await expect(composer).toHaveValue(prompt);
  const accepted = page.waitForResponse((response) => response.url().endsWith(`/v1/threads/${thread.id}/runs`) && response.request().method() === "POST");
  await composer.press("Enter");
  const response = await accepted;
  expect(response.status()).toBe(202);
  expect(response.request().postDataJSON().artifact_references).toEqual([{ artifact_id: artifact.id, expected_version: latest.version }]);
  const detail = await readThread(request, thread.id);
  expect(detail.runs).toHaveLength(2);
  expect(detail.messages.flatMap((message) => message.parts).find((part) => part.type === "artifact_reference"))
    .toMatchObject({ artifact_id: artifact.id, version: latest.version, content: latest.content });
  await expect(composer).toHaveValue("");
  await expect(page.getByTestId("composer-artifact-reference")).toHaveCount(0);
});

test("a late acceptance from another thread preserves the current draft and document reference", async ({ page, request }) => {
  test.setTimeout(60_000);
  const first = await createDocument(request);
  const second = await createDocument(request);
  await setup(page, first.thread, "en");
  await attachDocument(page, first.artifact, "en");
  let release!: () => void;
  let didAccept!: (run: Run) => void;
  let rejectAcceptance!: (error: unknown) => void;
  let finishRoute!: () => void;
  let routeStarted = false;
  let originalFailure: unknown;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const acceptedAtServer = new Promise<Run>((resolve, reject) => { didAccept = resolve; rejectAcceptance = reject; });
  // A failed route must reject the server-acceptance wait, even if the test is
  // still finishing its Enter key action when the request fails.
  void acceptedAtServer.catch(() => undefined);
  const routeFinished = new Promise<void>((resolve) => { finishRoute = resolve; });
  const postURL = `${api}/v1/threads/${first.thread.id}/runs`;
  await page.route(postURL, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    routeStarted = true;
    try {
      // Exactly one real POST is forwarded. Only its response delivery is gated.
      const response = await route.fetch({ timeout: 10_000 });
      expect(response.status()).toBe(202);
      didAccept(await response.json() as Run);
      await gate;
      await route.fulfill({ response });
    } catch (error) {
      rejectAcceptance(error);
      throw error;
    } finally {
      finishRoute();
    }
  });
  try {
    const composer = page.getByRole("textbox", { name: "Message input", exact: true });
    await composer.fill(`Explain the first saved document ${randomUUID()}`);
    await composer.press("Enter");
    const firstRun = await boundedWait(acceptedAtServer, 12_000, "The gated POST was not accepted by the server");
    const streams: string[] = [];
    page.on("request", (outgoing) => {
      if (new URL(outgoing.url()).pathname === `/v1/runs/${firstRun.id}/events`) streams.push(outgoing.url());
    });
    const destination = page.getByRole("button", { name: second.thread.title, exact: true });
    if (!await destination.isVisible()) await page.getByRole("button", { name: "Toggle sidebar", exact: true }).first().click();
    await destination.click();
    await expect(page).toHaveURL(new RegExp(`thread=${second.thread.id}`));
    await attachDocument(page, second.artifact, "en");
    const nextDraft = `Keep the second document draft ${randomUUID()}`;
    await composer.fill(nextDraft);
    const delivered = page.waitForResponse((response) => response.url() === postURL && response.request().method() === "POST");
    release();
    expect((await delivered).status()).toBe(202);
    // Allow React to flush the accepted-response callback before checking scope.
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    await expect(page).toHaveURL(new RegExp(`thread=${second.thread.id}`));
    await expect(composer).toHaveValue(nextDraft);
    await expect(page.getByTestId("composer-artifact-reference")).toBeVisible();
    await page.getByTestId("composer-artifact-reference").getByRole("button", { name: "View referenced document", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: second.artifact.title, exact: true });
    await expect(dialog.locator("footer")).toContainText(second.artifact.id);
    await expect(dialog.locator("footer")).not.toContainText(first.artifact.id);
    expect(streams).toEqual([]);
    expect((await readThread(request, second.thread.id)).runs).toHaveLength(1);
  } catch (error) {
    originalFailure = error;
    throw error;
  } finally {
    release();
    try {
      if (routeStarted) await boundedWait(routeFinished, 5_000, "The released POST route did not finish during cleanup");
    } catch (error) {
      if (!originalFailure) throw error;
      test.info().annotations.push({ type: "cleanup", description: String(error) });
    } finally {
      // Preserve the first UI failure instead of waiting indefinitely for a
      // route after the page or request has already been interrupted.
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  }
});

async function boundedWait<T>(promise: Promise<T>, timeout: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeout); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test("reference preview animates, traps keyboard focus and restores focus after Escape", async ({ page, request }) => {
  test.setTimeout(60_000);
  const { thread, artifact } = await createDocument(request);
  await setup(page, thread, "en");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openDocument(page, artifact, "en");
  await page.evaluate(() => {
    const samples: Array<{ className: string; opacity: string; transform: string }> = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target;
        if (target instanceof HTMLElement && target.matches(".composer-artifact-reference, .artifact-reference-dialog")) {
          samples.push({ className: target.className, opacity: target.style.opacity, transform: target.style.transform });
        }
      }
    });
    observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["style"] });
    Object.assign(window, { __referenceMotionSamples: samples, __referenceMotionObserver: observer });
  });
  await page.getByRole("button", { name: "Use in conversation", exact: true }).click();
  const reference = page.getByTestId("composer-artifact-reference");
  await expect(reference).toBeVisible();
  await expect.poll(() => reference.evaluate((element) => (element as HTMLElement).style.transform)).toBe("");
  const preview = reference.getByRole("button", { name: "View referenced document", exact: true });
  await preview.click();
  const dialog = page.getByRole("dialog", { name: artifact.title, exact: true });
  const close = dialog.getByRole("button", { name: "Close document reference", exact: true });
  await expect(dialog).toBeVisible();
  await expect(close).toBeFocused();
  await expect.poll(() => dialog.evaluate((element) => (element as HTMLElement).style.transform)).toBe("");
  expect(await dialog.locator("pre").textContent()).toBe(artifact.content);
  await page.keyboard.press("Tab");
  await expect(dialog.locator("pre")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.locator("pre")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(preview).toBeFocused();
  const samples = await page.evaluate(() => {
    const state = window as Window & {
      __referenceMotionSamples?: Array<{ className: string; opacity: string; transform: string }>;
      __referenceMotionObserver?: MutationObserver;
    };
    state.__referenceMotionObserver?.disconnect();
    return state.__referenceMotionSamples ?? [];
  });
  for (const className of ["composer-artifact-reference", "artifact-reference-dialog"]) {
    expect(samples.some((sample) => sample.className.includes(className) && sample.opacity !== "" && Number(sample.opacity) < 1 && sample.transform !== "")).toBe(true);
  }
  expect(await reference.evaluate((element) => {
    const { opacity, visibility, transform } = (element as HTMLElement).style;
    return { opacity, visibility, transform };
  })).toEqual({ opacity: "", visibility: "", transform: "" });
});

test("answer quotes locate only unique text in the sent document snapshot", async ({ page, request }, testInfo) => {
  test.setTimeout(60_000);
  const locale = testInfo.project.name === "mobile" ? "zh" : "en";
  const unique = "The archive opens on Friday.";
  const repeated = "A second copy is available.";
  const lines = Array.from({ length: 100 }, (_, index) => `Archive record ${index + 1}.`);
  const content = [repeated, ...lines, unique, repeated].join("\n");
  const { thread, artifact } = await createDocument(request);
  const source = await patchDocument(request, artifact, content);
  await setup(page, thread, locale);
  await attachDocument(page, source, locale);
  const composer = page.getByRole("textbox", { name: locale === "zh" ? "消息输入" : "Message input", exact: true });
  const prompt = "Quote the archive details [quote-location-fixture]";
  await composer.fill(prompt);
  await composer.press("Enter");

  const turn = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(prompt, { exact: true }) });
  await expect(turn.getByTestId("message-artifact-reference")).toHaveCount(1);
  const answer = turn.locator(".agent-turn");
  await expect(answer.locator("blockquote")).toHaveCount(3);
  const action = { name: locale === "zh" ? "查看引文原文" : "Show in document", exact: true };
  const trigger = answer.getByRole("button", action);
  await expect(trigger).toHaveCount(1);

  async function inspectSnapshot(closeWithEscape: boolean) {
    await trigger.scrollIntoViewIfNeeded();
    const history = page.locator(".conversation-scroll");
    const scrollPosition = await history.evaluate((element) => element.scrollTop);
    await trigger.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.matches("dialog:modal"))).toBe(true);
    const quote = dialog.locator("mark");
    await expect(quote).toHaveText(unique);
    await expect(quote).toBeFocused();
    const body = dialog.locator("pre");
    expect(await body.textContent()).toBe(content);
    await expect.poll(() => quote.evaluate((mark) => {
      const body = mark.closest("pre")!;
      const viewport = body.getBoundingClientRect();
      const highlight = mark.getBoundingClientRect();
      return body.scrollTop > 0 && highlight.top >= viewport.top && highlight.bottom <= viewport.bottom + 1;
    })).toBe(true);
    if (!closeWithEscape) await dialog.screenshot({ path: testInfo.outputPath("matched-passage.png"), animations: "disabled" });
    if (closeWithEscape) await page.keyboard.press("Escape");
    else await dialog.getByRole("button", { name: locale === "zh" ? "关闭文档引用" : "Close document reference", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect.poll(() => history.evaluate((element) => element.scrollTop)).toBeCloseTo(scrollPosition, 0);
  }

  await inspectSnapshot(true);
  await patchDocument(request, source, "The archive is now closed.");
  await page.reload();
  await inspectSnapshot(false);

  const followup = "Repeat those quotes [quote-location-fixture]";
  await composer.fill(followup);
  await composer.press("Enter");
  const unbound = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(followup, { exact: true }) });
  await expect(unbound.locator("blockquote")).toHaveCount(3);
  await expect(unbound.getByTestId("message-artifact-reference")).toHaveCount(0);
  await expect(unbound.getByRole("button", action)).toHaveCount(0);
  await expect(trigger).toHaveCount(1);
});

test("answer quotes search only the selected attachment from the originating turn", async ({ page, request }, info) => {
  test.setTimeout(90_000);
  const zh = info.project.name === "mobile";
  const unique = "The archive opens on Friday.";
  const repeated = "A second copy is available.";
  const missing = "The archive opens next week.";
  const thread = await createThread(request, `Attachment quote ${randomUUID()}`);
  const pdfName = "archive.pdf";
  const wordName = "access.docx";
  const textName = "register.txt";
  execFileSync("uv", ["run", "--project", "apps/api", "python", "tests/e2e/fixtures/write_quote_documents.py", info.outputDir, unique, repeated]);
  const pdf = await readFile(info.outputPath(pdfName));
  async function upload(name: string, buffer: Buffer, mimeType = "text/plain") {
    const response = await request.post(api + "/v1/attachments", {
      headers, multipart: { file: { name, mimeType, buffer }, upload_id: randomUUID() },
    });
    expect(response.status()).toBe(201);
    return (await response.json()).id as string;
  }
  const pdfId = await upload(pdfName, pdf, "application/pdf");
  const wordId = await upload(wordName, await readFile(info.outputPath(wordName)), "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const textId = await upload(textName, Buffer.from("Reading room register entry.\n".repeat(2500) + "\n".repeat(180) + unique));
  async function send(label: string, attachmentIds: string[], marker = "[quote-location-fixture]") {
    const prompt = label + " " + marker;
    const result = await request.post(`${api}/v1/threads/${thread.id}/runs`, {
      headers, data: { input: prompt, attachment_ids: attachmentIds },
    });
    expect(result.status()).toBe(202);
    const run: Run = await result.json();
    await expect.poll(async () => {
      const snapshot = await request.get(`${api}/v1/runs/${run.id}`, { headers });
      return (await snapshot.json()).status;
    }, { timeout: 20_000 }).toBe("completed");
    return page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(prompt, { exact: true }) });
  }
  const first = await send("Quote the register", [textId]);
  const multi = await send("Quote these two files", [wordId, pdfId]);
  const unbound = await send("Repeat without files", []);
  const secondNote = await upload("notes.txt", Buffer.from("An unrelated note."));
  const sameName = await send("Compare two files with the same name", [
    await upload("notes.txt", Buffer.from(unique)), secondNote,
  ]);
  const noticeName = "档案室开放通知.pdf";
  const noticeId = await upload(noticeName, await readFile(info.outputPath(noticeName)), "application/pdf");
  const notice = await send("材料什么时候开放查阅？", [noticeId], "[zh-quote-location-fixture]");
  const queries: { id: string; quote: string; occurrence: number }[] = [];
  const downloads: string[] = [];
  page.on("request", (req) => {
    const path = new URL(req.url()).pathname;
    const lookup = path.match(/^\/v1\/attachments\/([^/]+)\/passages$/);
    if (lookup && req.method() === "POST") queries.push({ id: lookup[1]!, ...req.postDataJSON() });
    const raw = path.match(/^\/v1\/attachments\/([^/]+)\/content$/);
    if (raw && req.method() === "GET") downloads.push(raw[1]!);
  });
  await setup(page, thread, zh ? "zh" : "en");
  const action = { name: zh ? "在附件中查找" : "Find in attachment", exact: true };
  const quotes = [unique, missing, repeated];
  const actionFor = (turn: typeof first, quote: string) => turn.getByRole("button", action).nth(quotes.indexOf(quote));
  const viewer = (name: string) => page.getByRole("dialog", { name, exact: true });
  await expect(unbound.locator("blockquote")).toHaveCount(3);
  await expect(unbound.getByRole("button", action)).toHaveCount(0);
  await expect(first.getByRole("button", action)).toHaveCount(3);
  await expect(multi.getByRole("button", action)).toHaveCount(3);
  expect(queries).toEqual([]);

  for (const name of [pdfName, wordName]) {
    const file = multi.locator(".user-message").getByRole("button", { name: (zh ? "预览 " : "Preview ") + name, exact: true });
    await file.click();
    const original = viewer(name);
    const passage = original.getByRole("radio", { name: unique, exact: true });
    await passage.click();
    await expect(passage).toBeChecked();
    await expect(original.getByRole("button", { name: zh ? "就这段追问" : "Ask about this excerpt", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(file).toBeFocused();
  }

  const singleTrigger = actionFor(first, unique);
  await singleTrigger.click();
  await expect(viewer(textName).locator("mark")).toHaveText(unique);
  await expect(viewer(textName).locator("mark")).toBeInViewport({ ratio: 1 });
  await expect(viewer(textName).getByRole("button", { name: zh ? "关闭预览" : "Close preview" })).toBeFocused();
  expect(queries).toEqual([{ id: textId, quote: unique, occurrence: 1 }]);
  await page.keyboard.press("Escape");
  await expect(singleTrigger).toBeFocused();
  await page.reload();
  await expect(multi.getByRole("button", action)).toHaveCount(3);
  expect(queries).toHaveLength(1);

  const chooser = page.getByRole("dialog", { name: zh ? "选择附件" : "Choose an attachment", exact: true });
  async function choose(quote: string, name: string) {
    const trigger = actionFor(multi, quote);
    const before = queries.length;
    await trigger.click();
    const source = chooser.getByRole("button", { name, exact: true });
    await expect(chooser.getByRole("button", { name: pdfName, exact: true })).toBeVisible();
    await expect(chooser.getByRole("button", { name: wordName, exact: true })).toBeVisible();
    await expect(chooser.getByRole("button", { name: textName, exact: true })).toHaveCount(0);
    expect(queries).toHaveLength(before);
    await source.click();
    const dialog = viewer(name);
    await expect(dialog).toBeVisible();
    await expect.poll(() => queries.slice(before)).toEqual([{ id: name === pdfName ? pdfId : wordId, quote, occurrence: 1 }]);
    async function close() {
      await page.keyboard.press("Escape");
      await expect(source).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
    return { dialog, close };
  }

  const word = await choose(unique, wordName);
  await expect(word.dialog.locator("mark")).toHaveText(unique);
  await word.close();
  const absent = await choose(missing, pdfName);
  const noMatch = zh ? "在此附件中未找到匹配的引文。" : "No match was found in this attachment.";
  await expect(absent.dialog).toContainText(noMatch);
  await expect(absent.dialog.locator("mark")).toHaveCount(0);
  await absent.close();

  const duplicate = await choose(repeated, pdfName);
  const prev = duplicate.dialog.getByRole("button", { name: zh ? "上一个匹配" : "Previous match" });
  const next = duplicate.dialog.getByRole("button", { name: zh ? "下一个匹配" : "Next match" });
  await expect(duplicate.dialog.locator("mark")).toHaveText(repeated);
  await expect(duplicate.dialog).toContainText(zh ? "第 1 处，共 2 处" : "1 of 2");
  await expect(duplicate.dialog).toContainText(zh ? "第 1 页" : "Page 1");
  const beforeNavigate = queries.length;
  await next.click();
  await expect(duplicate.dialog).toContainText(zh ? "第 2 处，共 2 处" : "2 of 2");
  await expect(duplicate.dialog).toContainText(zh ? "第 3 页" : "Page 3");
  await expect(duplicate.dialog.locator("mark")).toHaveText(repeated);
  if (zh) await page.screenshot({ path: info.outputPath("attachment-passage-zh-mobile.png"), animations: "disabled" });
  await prev.click();
  await expect(duplicate.dialog).toContainText(zh ? "第 1 页" : "Page 1");
  expect(queries.slice(beforeNavigate)).toEqual([
    { id: pdfId, quote: repeated, occurrence: 2 },
    { id: pdfId, quote: repeated, occurrence: 1 },
  ]);
  await duplicate.close();

  const found = await choose(unique, pdfName);
  await expect(found.dialog.locator("mark")).toHaveText(unique);
  await expect(found.dialog).toContainText(zh ? "第 3 页" : "Page 3");
  expect(downloads).toEqual([]);
  const received = page.waitForEvent("download");
  await found.dialog.getByRole("button", { name: zh ? "下载原文件" : "Download original" }).click();
  const download = await received;
  expect(download.suggestedFilename()).toBe(pdfName);
  expect(await readFile((await download.path())!)).toEqual(pdf);
  expect(downloads).toEqual([pdfId]);
  await found.close();

  await actionFor(sameName, unique).click();
  await expect(chooser.getByRole("button", { name: zh ? "notes.txt（附件 1）" : "notes.txt (attachment 1)", exact: true })).toBeVisible();
  const secondSource = chooser.getByRole("button", { name: zh ? "notes.txt（附件 2）" : "notes.txt (attachment 2)", exact: true });
  await secondSource.click();
  await expect(viewer("notes.txt")).toContainText(noMatch);
  await expect(viewer("notes.txt").locator("mark")).toHaveCount(0);
  expect(queries.at(-1)).toEqual({ id: secondNote, quote: unique, occurrence: 1 });
  await page.keyboard.press("Escape");
  await expect(secondSource).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(actionFor(sameName, unique)).toBeFocused();

  const chineseQuote = "材料将在周五开放。";
  await expect(notice.locator("blockquote")).toHaveText(chineseQuote);
  await notice.getByRole("button", action).click();
  const noticeDialog = viewer(noticeName);
  await expect(noticeDialog).toContainText(zh ? "第 2 页" : "Page 2");
  expect(await noticeDialog.locator("mark").textContent()).toBe("材料将在\n周五开放。");
  expect(queries.at(-1)).toEqual({ id: noticeId, quote: chineseQuote, occurrence: 1 });
  if (zh) await noticeDialog.screenshot({ path: info.outputPath("chinese-pdf-passage-mobile.png"), animations: "disabled" });
  const ask = noticeDialog.getByRole("button", { name: zh ? "追问这段原文" : "Ask about this passage", exact: true });
  await ask.click();
  const input = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input", exact: true });
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  const chip = page.getByTestId("composer-passage-reference");
  await expect(chip).toContainText(zh ? "第 2 页" : "Page 2");
  const question = "这里的“周五开放”指的是材料还是档案室？";
  if (zh) {
    await input.fill(question);
    await page.locator(".composer").screenshot({ path: info.outputPath("chinese-passage-question.png"), animations: "disabled" });
  }
  const followup = question + " [passage-followup-fixture]";
  await input.fill(followup);
  await input.press("Enter");
  const reply = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(followup, { exact: true }) }).locator(".agent-turn");
  await expect(reply.locator("blockquote")).toHaveText(chineseQuote);
  const savedLink = reply.getByRole("button", { name: zh ? `查看引用原文：${noticeName}` : `View referenced passage: ${noticeName}`, exact: true });
  await savedLink.click();
  const savedDialog = viewer(zh ? `引用原文：${noticeName}` : `Referenced passage: ${noticeName}`);
  await expect(savedDialog).toContainText(zh ? "第 2 页" : "Page 2");
  await expect(savedDialog.locator("mark")).toHaveJSProperty("textContent", "材料将在\n周五开放。");
});

test("a passage follow-up preserves the selected occurrence from draft to the model and saved reply", async ({ page, request }, info) => {
  test.setTimeout(60_000);
  const zh = info.project.name === "mobile";
  const thread = await createThread(request, "Archive follow-up " + randomUUID());
  const quote = "A second copy is available.";
  const name = "archive.pdf";
  execFileSync("uv", ["run", "--project", "apps/api", "python", "tests/e2e/fixtures/write_quote_documents.py",
    info.outputDir, "The archive opens on Friday.", quote]);
  const upload = async (filename: string, buffer: Buffer, mimeType: string) => {
    const result = await request.post(api + "/v1/attachments", { headers, multipart: {
      upload_id: randomUUID(), file: { name: filename, buffer, mimeType },
    } });
    expect(result.status()).toBe(201);
    return (await result.json()).id as string;
  };
  const attachmentId = await upload(name, await readFile(info.outputPath(name)), "application/pdf");
  const otherId = await upload("notes.txt", Buffer.from("Unrelated."), "text/plain");
  const runURL = `${api}/v1/threads/${thread.id}/runs`;
  const seed = await request.post(runURL, { headers, data: { input: "[quote-location-fixture]", attachment_ids: [attachmentId, otherId] } });
  expect(seed.status()).toBe(202);
  const original = await seed.json() as Run;
  await expect.poll(async () => (await (await request.get(`${api}/v1/runs/${original.id}`, { headers })).json()).status).toBe("completed");
  await setup(page, thread, zh ? "zh" : "en");
  const draft = page.getByRole("textbox", { name: zh ? "消息输入" : "Message input" });
  const question = (zh ? "这段话具体指哪一份副本？" : "Which copy does this passage describe?") + " [passage-followup-fixture]";
  await draft.fill(question);
  const initialTurn = page.locator(".conversation-turn").first();
  await initialTurn.getByRole("button", { name: zh ? "在附件中查找" : "Find in attachment", exact: true }).nth(2).click();
  const chooser = page.getByRole("dialog", { name: zh ? "选择附件" : "Choose an attachment", exact: true });
  await chooser.getByRole("button", { name, exact: true }).click();
  const source = page.getByRole("dialog", { name, exact: true });
  const nextHit = page.waitForResponse(res => res.url().endsWith(`/attachments/${attachmentId}/passages`) && res.request().postDataJSON().occurrence === 2);
  await source.getByRole("button", { name: zh ? "下一个匹配" : "Next match" }).click();
  const found = await (await nextHit).json();
  const pointer = { attachment_id: attachmentId, start: found.start, end: found.end };
  const previewURL = `${api}/v1/threads/${thread.id}/passage-preview`;
  const resolve = page.waitForResponse(res => res.url() === previewURL);
  const calls: string[] = [];
  page.on("request", req => { if (req.method() === "POST") calls.push(req.url()); });
  await source.getByRole("button", { name: zh ? "追问这段原文" : "Ask about this passage", exact: true }).click();
  const preview = await resolve;
  expect(preview.request().postDataJSON()).toEqual(pointer);
  const snapshot = await preview.json();
  expect(snapshot).toMatchObject({ ...pointer, type: "attachment_passage", name, source_message_id: original.input_message_id, page_start: 3, match: quote });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(question);
  const chip = page.getByTestId("composer-passage-reference");
  await expect(chip).toContainText(zh ? "第 3 页" : "Page 3");
  expect(calls).not.toContain(runURL);
  const stored = await page.evaluate(() => JSON.stringify(sessionStorage));
  expect(stored).toContain(attachmentId);
  expect(stored).not.toContain(quote);

  let failRestore = true;
  await page.route(previewURL, route => failRestore ? route.fulfill({ status: 503, body: "" }) : route.continue());
  await page.reload();
  await expect(chip.getByRole("button", { name: zh ? "重试" : "Retry", exact: true })).toBeVisible();
  const send = page.locator(".composer .send-button");
  await expect(send).toBeDisabled();
  await expect(draft).toHaveValue(question);
  failRestore = false;
  await chip.getByRole("button", { name: zh ? "重试" : "Retry", exact: true }).click();
  await expect(send).toBeEnabled();
  const viewLabel = zh ? `查看引用原文：${name}` : `View referenced passage: ${name}`;
  const viewer = page.getByRole("dialog", { name: zh ? `引用原文：${name}` : `Referenced passage: ${name}`, exact: true });
  await chip.getByRole("button", { name: viewLabel }).click();
  await expect(viewer.locator("mark")).toHaveText(quote);
  await page.keyboard.press("Escape");
  await expect(chip.getByRole("button", { name: viewLabel })).toBeFocused();
  expect(calls).not.toContain(runURL);
  await page.route(runURL, route => route.fulfill({ status: 503, contentType: "application/json", body: '{"detail":"Temporary interruption"}' }), { times: 1 });
  await send.click();
  await expect(page.getByText("Temporary interruption", { exact: true }).first()).toBeVisible();
  await expect(draft).toHaveValue(question);
  await expect(chip).toContainText(name);
  const accepted = page.waitForResponse(res => res.url() === runURL && res.status() === 202);
  await send.click();
  const res = await accepted;
  expect(res.request().postDataJSON().passage_reference).toEqual(pointer);
  expect(res.request().postDataJSON().attachment_ids).toEqual([]);
  const run = await res.json() as Run;
  const turn = page.locator(".conversation-turn").filter({ has: page.locator(".user-message").getByText(question, { exact: true }) });
  const answer = turn.locator(".agent-turn");
  await expect(answer.locator("blockquote")).toHaveText(quote);
  await expect(answer).toContainText("archive.pdf · 3");
  await expect(chip).toHaveCount(0);
  await expect(draft).toHaveValue("");
  const threadHistory = await readThread(request, thread.id);
  expect(threadHistory.runs).toHaveLength(2);
  const saved = threadHistory.messages.find(msg => msg.id === run.input_message_id);
  expect(saved?.parts).toEqual([{ type: "text", text: question }, snapshot]);
  await page.reload();
  const savedSource = turn.locator(".user-message").getByRole("button", { name: viewLabel });
  await savedSource.click();
  await expect(viewer.locator("mark")).toHaveText(quote);
  await expect(viewer).toContainText(zh ? "第 3 页" : "Page 3");
  await page.keyboard.press("Escape");
  await expect(savedSource).toBeFocused();
  await answer.getByRole("button", { name: viewLabel }).click();
  await expect(viewer.locator("mark")).toHaveText(quote);
  const askAction = { name: zh ? "追问这段原文" : "Ask about this passage", exact: true };
  await viewer.getByRole("button", askAction).click();
  await expect(draft).toBeFocused();
  await expect(chip).toContainText(quote);
  const nextQuestion = zh ? "这和开放时间有什么关系？" : "How does that relate to the opening date?";
  await draft.fill(nextQuestion);
  const otherQuote = "The archive opens on Friday.";
  await initialTurn.getByRole("button", { name: zh ? "在附件中查找" : "Find in attachment", exact: true }).first().click();
  await chooser.getByRole("button", { name, exact: true }).click();
  await expect(source.locator("mark")).toHaveText(otherQuote);
  const askOther = source.getByRole("button", askAction);
  const replace = source.getByRole("button", { name: zh ? "替换草稿中的引用" : "Replace draft passage", exact: true });
  await askOther.click();
  await expect(replace).toBeFocused();
  await source.getByRole("button", { name: zh ? "保留原引用" : "Keep existing passage", exact: true }).click();
  await expect(askOther).toBeFocused();
  await expect(replace).toHaveCount(0);
  await expect(chip).toContainText(quote);
  await expect(draft).toHaveValue(nextQuestion);
  await askOther.click();
  await expect(replace).toBeFocused();
  await replace.click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue(nextQuestion);
  await expect(chip).toContainText(otherQuote);
  await expect(chip).not.toContainText(quote);
  expect((await readThread(request, thread.id)).runs).toHaveLength(2);
  expect(calls).not.toContain(api + "/v1/attachments");
});
