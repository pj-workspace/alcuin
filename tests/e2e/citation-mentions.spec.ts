import { expect, test, type Page } from "@playwright/test";
import type { BootstrapPayload, Thread, ThreadDetail } from "../../packages/contracts/src/index";

const threadId = "thr_citation_mentions";
const runIds = ["run_mentions_previous", "run_mentions_current"];
const timestamp = "2026-06-14T08:00:00Z";

async function openConversation(page: Page, zh: boolean) {
  const questions = zh ? ["从哪里入馆？", "阅览室有哪些规定？"] : ["Where is the entrance?", "What are the reading room rules?"];
  const previous = zh ? "请从庭院入口进馆。" : "Enter through the courtyard.";
  const first = zh ? "请在服务台登记。" : "Register at the front desk.";
  const second = zh ? "归还书籍时请使用蓝色书箱。" : "Return books in the blue bin.";
  const linked = zh ? "借阅期限" : "Loan period";
  const source = zh ? "读者指南" : "Reader guide";
  const unused = zh ? "值班表" : "Desk rota";
  const answers = [`${previous} [[cite:s1]]`, [
    `${first} [[cite:s1]]`, "```text\n[[cite:s1]] [[cite:s2]]\n```",
    "[Reference website](https://unrelated.example.org)", `${second} [[cite:s1]]`, `[${linked}](https://library.example.org/1)`,
  ].join("\n\n")];
  let thread: Thread;
  await page.addInitScript(locale => localStorage.setItem("alcuin-locale", locale), zh ? "zh" : "en");
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data: BootstrapPayload = await response.json();
    const agent = data.agents[0];
    thread = { id: threadId, workspace_id: data.workspace.id, agent_id: agent.id, agent_version_id: agent.current_version_id,
      title: source, title_status: "ready", context: {}, created_at: timestamp };
    await route.fulfill({ response, json: { ...data, threads: [thread], runs: [] } });
  });
  function detail(): ThreadDetail {
    const shared = { workspace_id: thread.workspace_id, thread_id: threadId, agent_version_id: thread.agent_version_id, created_at: timestamp };
    return {
      thread,
      runs: runIds.map((id, i) => ({ ...shared, id, input: questions[i], status: "completed", completed_at: timestamp })),
      messages: runIds.flatMap((id, i) => [questions[i], answers[i]].map((text, j) => ({
        ...shared, id: `msg_mentions_${i}_${j}`, role: j ? "assistant" as const : "user" as const, run_id: id,
        status: "completed" as const, sequence: 2 * i + j + 1, parts: [{ type: "text" as const, text }],
      }))),
      citation_events: runIds.flatMap((id, i) => (i ? [source, unused] : [source]).map((label, j) => ({
        id: `evt_mentions_${i}_${j}`, run_id: id, sequence: j + 1, timestamp, type: "citation.created" as const,
        payload: { citation_id: `s${j + 1}`, label, source: "Library", locator: `https://library.example.org/${j + 1}`, snippet: label },
      }))),
    };
  }
  await page.route(`**/v1/threads/${threadId}`, route => route.fulfill({ json: detail() }));
  await page.route(`**/v1/threads/${threadId}/artifacts?*`, route => route.fulfill({ json: [] }));
  for (const [i, id] of runIds.entries()) {
    await page.route(`**/v1/runs/${id}`, route => {
      const data = detail();
      return route.fulfill({ json: { ...data.runs[i], events: data.citation_events?.filter(event => event.run_id === id) } });
    });
  }
  await page.goto(`/studio?thread=${threadId}`);
  return { first, second, linked, source, unused };
}

test("source mentions navigate to the exact passage and back in the same answer", async ({ page }, info) => {
  const zh = info.project.name === "mobile";
  const { first, second, linked, source, unused } = await openConversation(page, zh);
  const turn = (id: string) => page.locator(`.conversation-turn[data-run-id="${id}"] .agent-turn`);
  await expect(turn(runIds[0]).locator(".citation-inline")).toHaveCount(1);
  const answer = turn(runIds[1]);
  const markers = answer.locator(".markdown-content .citation-inline");
  await expect(markers).toHaveCount(3);
  await markers.nth(1).click();
  const preview = page.locator(".citation-preview");
  await expect(preview).toBeVisible();
  const passage = preview.getByRole("group", { name: zh ? "回复中的引用位置" : "Cited in this answer", exact: true });
  await expect(passage.getByText(second, { exact: true })).toBeVisible();
  await expect(passage).not.toContainText(first);
  await expect(preview.locator(".citation-excerpt")).toHaveText(source);
  await expect(answer.locator(".citation-inline[aria-controls]")).toHaveCount(1);
  await expect(markers.nth(1)).toHaveAttribute("aria-controls", (await preview.getAttribute("id"))!);
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  const sources = answer.getByRole("region", { name: zh ? "来源与证据" : "Sources & evidence", exact: true });
  const toggle = sources.locator(".citation-sources-toggle");
  await expect(toggle).toHaveAccessibleName(zh ? "引用了 1 个来源" : "1 source cited");
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(sources.getByRole("list", { name: zh ? "正文引用" : "Cited sources", exact: true })).toContainText(source);
  await expect(sources.getByRole("list", { name: zh ? "其他来源" : "Other sources", exact: true })).toContainText(unused);
  const row = sources.getByRole("button", { name: new RegExp(source) });
  await row.click();
  const region = sources.getByRole("region", { name: zh ? "正文引用位置" : "Mentions in this answer", exact: true });
  const mentions = region.getByRole("button");
  await expect(mentions).toHaveCount(3);
  await expect(mentions.nth(0)).toContainText(first);
  await expect(mentions.nth(1)).toContainText(second);
  await expect(mentions.nth(2)).toContainText(linked);
  await mentions.nth(1).click();
  await expect(markers.nth(1)).toBeFocused();
  await expect(markers.nth(1)).toBeInViewport();
  const back = page.getByRole("button", { name: zh ? "返回来源" : "Back to source", exact: true });
  await back.click();
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(mentions.nth(1)).toBeFocused();
  await expect(mentions.nth(1)).toBeInViewport();
  await sources.getByRole("button", { name: new RegExp(unused) }).click();
  await expect(region.getByRole("button")).toHaveCount(0);
  await expect(region).toContainText(zh ? "正文中未引用此来源。" : "This source is not cited in the answer.");
});
