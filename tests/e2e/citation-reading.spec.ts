import { expect, test, type Locator, type Page } from "@playwright/test";
import type { BootstrapPayload, Thread, ThreadDetail } from "../../packages/contracts/src/index";

const threadId = "thr_citation_reading";
const runId = "run_citation_reading";
const timestamp = "2026-06-14T08:00:00Z";

async function openReading(page: Page, zh: boolean) {
  const title = zh ? "社区图书馆周末参观计划" : "A weekend at the community library";
  const question = zh ? "周六带孩子去图书馆，几点进馆合适？怎么预约故事会？"
    : "When should we arrive on Saturday, and how do we reserve a seat for story time?";
  const labels = zh ? ["周末开放与入馆指南", "亲子故事会预约说明"] : ["Weekend visitor guide", "Family story time reservations"];
  const guidance = zh ? [
    "周六上午九点开馆，家庭读者可从东门进入。服务台提供儿童区地图与当日活动单。",
    "推婴儿车的家庭可从庭院坡道进入，沿一层蓝色指示牌前往儿童阅览室。",
    "如需无障碍座位，请在抵达时告知志愿者。随身物品可以存放在入口右侧的储物柜。",
    "活动开始前十分钟开放签到，已预约的家庭请在故事角旁出示预约记录。",
  ] : [
    "The library opens at nine on Saturday. Pick up a children's floor map and the day's programme at the east entrance.",
    "Families with pushchairs can use the courtyard ramp and follow the blue signs to the children's room.",
    "Ask the welcome desk for accessible seating. Lockers for bags are available beside the entrance.",
    "Check-in starts ten minutes before the first reading. Show your booking at the story corner.",
  ];
  const slots = Array.from({ length: 24 }, (_, i) => {
    const time = Math.floor(i / 4) + 9 + ":" + String(i % 4 * 15).padStart(2, "0");
    return time + " · " + guidance[i % guidance.length];
  });
  const snippets = [zh ? slots.join("\n\n") : guidance.join(" "), zh ? "每周五下午开放线上预约，每组家庭只需登记一次。" : "Online booking opens every Friday afternoon. Register once per family."];
  const answer = [
    zh ? "建议九点从东门进馆，先到服务台领儿童区地图。[[cite:s1]]" : "Arrive at nine and pick up a children's map at the east entrance. [[cite:s1]]",
    zh ? "故事会需要提前预约，周五下午即可登记。[[cite:s2]]" : "Book story time on Friday afternoon. One reservation covers the family. [[cite:s2]]",
    zh ? "### 周六现场服务时段" : "### Saturday visitor desk schedule", ...slots,
  ].join("\n\n");
  let thread: Thread;
  await page.addInitScript((locale) => {
    localStorage.setItem("alcuin-locale", locale);
    localStorage.setItem("alcuin-theme", locale === "en" ? "dark" : "light");
  }, zh ? "zh" : "en");
  await page.route("**/v1/bootstrap", async route => {
    const response = await route.fetch();
    const data = await response.json() as BootstrapPayload;
    const agent = data.agents[0];
    thread = { id: threadId, workspace_id: data.workspace.id, agent_id: agent.id, agent_version_id: agent.current_version_id,
      title, title_status: "ready", context: {}, created_at: timestamp };
    await route.fulfill({ response, json: { ...data, threads: [thread], runs: [] } });
  });
  function threadDetail(): ThreadDetail {
    const shared = { workspace_id: thread.workspace_id, thread_id: threadId, agent_version_id: thread.agent_version_id, created_at: timestamp };
    return {
      thread, runs: [{ ...shared, id: runId, input: question, status: "completed", completed_at: timestamp }],
      messages: [question, answer].map((text, i) => ({
        ...shared, id: "msg_reading_" + i, run_id: runId, status: "completed", role: i ? "assistant" : "user",
        sequence: i + 1, parts: [{ type: "text", text }],
      })),
      citation_events: labels.map((label, i) => ({
        id: "evt_reading_" + i, run_id: runId, sequence: i + 1, timestamp, type: "citation.created",
        payload: { citation_id: "s" + (i + 1), label, source: zh ? "社区图书馆" : "Community Library", locator: "https://library.example.org/visit/" + (i + 1), snippet: snippets[i] },
      })),
    };
  }
  await page.route("**/v1/threads/" + threadId, route => route.fulfill({ json: threadDetail() }));
  await page.route("**/v1/threads/" + threadId + "/artifacts?*", route => route.fulfill({ json: [] }));
  await page.route("**/v1/runs/" + runId, route => {
    const detail = threadDetail();
    return route.fulfill({ json: { ...detail.runs[0], events: detail.citation_events } });
  });
  await page.goto("/studio?thread=" + threadId);
  const markers = page.locator(".agent-turn .citation-inline");
  await expect(markers).toHaveCount(2);
  await markers.first().evaluate(node => node.scrollIntoView({ block: "center", behavior: "instant" }));
  return { markers, labels, preview: page.getByRole("dialog").filter({ has: page.locator(".citation-excerpt") }), timeline: page.locator(".conversation-scroll") };
}

const scrollTop = (element: Locator) => element.evaluate(node => node.scrollTop);

test("desktop citation closes when its marker scrolls out and Escape returns focus after reopening", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium");
  const { markers, labels, preview, timeline } = await openReading(page, false);
  const marker = markers.first();
  await marker.click();
  await expect(preview).toContainText(labels[0]);
  await page.screenshot({ path: info.outputPath("desktop-reading.png"), scale: "css", animations: "disabled" });
  await timeline.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(marker).not.toBeInViewport();
  await expect(preview).toHaveCount(0);
  await marker.click();
  await expect(preview).toContainText(labels[0]);
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await expect(marker).toBeFocused();
});

test("mobile citation keeps its close control reachable through a long excerpt and returns to each marker", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile");
  const { markers, labels, preview, timeline } = await openReading(page, true);
  for (const [i, title] of labels.entries()) {
    const marker = markers.nth(i);
    // Tap can scroll a marker into view before delivering input. Capture the
    // actual departure for each marker, before the native dialog opens.
    await marker.evaluate(button => {
      button.addEventListener("pointerdown", () => {
        button.setAttribute("data-departure-top", String(button.closest(".conversation-scroll")!.scrollTop));
      }, { once: true, capture: true });
    });
    await marker.tap();
    const departure = await marker.getAttribute("data-departure-top");
    expect(departure).not.toBeNull();
    const position = Number(departure);
    await expect(preview).toContainText(title);
    expect(await preview.evaluate(el => el.matches("dialog:modal"))).toBe(true);
    await expect.poll(async () => {
      const box = await preview.boundingBox();
      return box ? Math.abs(box.y + box.height - page.viewportSize()!.height) : Infinity;
    }).toBeLessThanOrEqual(2);
    const close = preview.getByRole("button", { name: "关闭证据" });
    if (i === 0) {
      await page.screenshot({ path: info.outputPath("mobile-reading.png"), scale: "css", animations: "disabled" });
      const distance = await preview.locator(".citation-excerpt").evaluate(el => {
        for (let node: HTMLElement | null = el as HTMLElement; node; node = node.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight) {
            node.scrollTop = node.scrollHeight;
            return node.scrollTop;
          }
          if (node.matches("dialog")) break;
        }
        return 0;
      });
      expect(distance).toBeGreaterThan(100);
    }
    await close.tap({ trial: true });
    await close.tap();
    await expect(preview).toHaveCount(0);
    await expect(marker).toBeFocused();
    expect(Math.abs(await scrollTop(timeline) - position)).toBeLessThanOrEqual(2);
  }
});

test("citation preview respects reduced motion", async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { markers, preview } = await openReading(page, info.project.name === "mobile");
  await markers.first().click();
  await expect(preview).toBeVisible();
  const running = await preview.evaluate(el => el.getAnimations({ subtree: true })
    .filter(animation => animation.playState === "running")
    .map(animation => animation instanceof CSSTransition ? animation.transitionProperty :
      animation instanceof CSSAnimation ? animation.animationName : animation.constructor.name));
  expect(running).toEqual([]);
});
