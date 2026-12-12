import { expect, test, type Page, type Route } from "@playwright/test";
import type { TaskPlanProposal } from "../../packages/contracts/src/platform";

const original: TaskPlanProposal = {
  goal: "Prepare a project brief",
  model: "deepseek-v4-flash-vision-exp",
  reasoning_effort: "medium",
  steps: [
    { title: "Gather notes", description: "Read the project notes." },
    { title: "Draft the brief", description: "Describe the project." },
  ],
};
const draft = [{ title: "Verify sources", description: "Check dates and authors." }, original.steps[1]];
const shorter = [{ title: "Summarize sources", description: "Write a verified summary." }];
const expanded = [...shorter, { title: "Review", description: "Check the summary." }];
const respond = (route: Route, steps: TaskPlanProposal["steps"]) => route.fulfill({ json: { ...original, steps } });

async function openDraft(page: Page, refine: (route: Route, attempt: number) => Promise<void>) {
  const requests: unknown[] = [];
  const taskWrites: string[] = [];
  await page.route(/\/v1\/(threads\/[^/]+\/tasks|tasks\/[^/]+\/commands)$/, (route) => {
    if (route.request().method() !== "POST") return route.continue();
    taskWrites.push(route.request().url());
    return route.abort();
  });
  const url = "**/v1/threads/*/task-plan-proposals";
  await page.route(url, (route) => {
    requests.push(route.request().postDataJSON().refinement);
    return refine(route, requests.length);
  });
  await page.route(url, (route) => respond(route, original.steps), { times: 1 });
  await page.addInitScript(() => localStorage.setItem("alcuin-locale", "en"));
  await page.goto("/studio?thread=new");
  await expect(page.getByRole("textbox", { name: "Message input", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Add content and tools" }).click();
  await page.getByRole("button", { name: "Plan first", exact: true }).click();
  await page.getByRole("textbox", { name: "Message input", exact: true }).fill(original.goal);
  await page.getByRole("button", { name: "Generate task plan", exact: true }).click();

  const preview = page.getByRole("region", { name: "Task plan preview" });
  const button = (name: string) => preview.getByRole("button", { name, exact: true });
  const field = (name: string) => preview.getByRole("textbox", { name, exact: true });
  const instruction = field("How should the plan change?");
  const blocked = () => expect(preview.getByRole("button", { name: "Confirm & run", disabled: false })).toBeHidden();
  async function checkDraft(steps: TaskPlanProposal["steps"]) {
    await expect(button("Confirm & run")).toBeEnabled();
    await expect(preview.getByRole("textbox", { name: /^Step title/ })).toHaveCount(steps.length);
    for (const [index, step] of steps.entries()) {
      await expect(field(`Step title ${index + 1}`)).toHaveValue(step.title);
      await expect(field(`What this step should accomplish ${index + 1}`)).toHaveValue(step.description);
    }
    expect(taskWrites).toEqual([]);
  }
  await field("Step title 1").fill(draft[0].title);
  await field("What this step should accomplish 1").fill(draft[0].description);
  await checkDraft(draft);
  await button("Refine plan").click();
  await expect(instruction).toBeVisible();
  await blocked();
  return { button, instruction, preview, blocked, checkDraft, requests };
}

test("cancels locally and ignores a late response after stopping refinement", async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let delivered = false;
  const { button, instruction, blocked, checkDraft, requests } = await openDraft(page, async (route) => {
    await gate;
    // Stop may already have aborted the browser request.
    await respond(route, shorter).catch(() => undefined);
    delivered = true;
  });
  await expect(button("Preview changes")).toBeDisabled();
  await instruction.fill("Do not send this");
  await button("Cancel refinement").click();
  await checkDraft(draft);
  expect(requests).toHaveLength(0);

  await button("Refine plan").click();
  await instruction.fill("Merge steps");
  await instruction.press("Control+Enter");
  try {
    await expect.poll(() => requests).toEqual([{ instruction: "Merge steps", steps: draft }]);
    await expect(button("Stop refining")).toBeVisible();
    await blocked();
    await button("Stop refining").click();
    await expect(instruction).toHaveValue("Merge steps");
  } finally {
    release();
  }
  await expect.poll(() => delivered).toBe(true);
  await expect(button("Apply changes")).toBeHidden();
  await expect(instruction).toHaveValue("Merge steps");
  expect(requests).toHaveLength(1);
  await button("Cancel refinement").click();
  await checkDraft(draft);
});

test("retries a failed request from the manual draft and discards the suggestion", async ({ page }) => {
  const { button, instruction, blocked, checkDraft, requests } = await openDraft(page, (route, attempt) =>
    attempt === 1 ? route.fulfill({ status: 503, json: { detail: "Planning unavailable" } }) : respond(route, shorter));
  await instruction.fill("Merge steps");
  const failure = page.waitForResponse((response) => response.url().endsWith("/task-plan-proposals") && response.status() === 503);
  await button("Preview changes").click();
  await failure;
  await expect(button("Preview changes")).toBeEnabled();
  await expect(instruction).toHaveValue("Merge steps");
  await blocked();
  await button("Preview changes").click();
  await expect(button("Apply changes")).toBeEnabled();
  await blocked();
  expect(requests).toEqual(Array(2).fill({ instruction: "Merge steps", steps: draft }));
  await button("Discard changes").click();
  await checkDraft(draft);
});

test("keeps the request editable when the provider returns the same steps", async ({ page }) => {
  const { button, instruction, preview, blocked, checkDraft } = await openDraft(page, (route) => respond(route, draft));
  await instruction.fill("Keep it concise");
  await button("Preview changes").click();
  await expect(preview.getByRole("status").filter({ hasText: "No changes" })).toBeVisible();
  await expect(instruction).toHaveValue("Keep it concise");
  await expect(button("Preview changes")).toBeEnabled();
  await expect(button("Apply changes")).toBeHidden();
  await blocked();
  await button("Cancel refinement").click();
  await checkDraft(draft);
});

test("edits the request, refines the applied draft and undoes only the last change", async ({ page }) => {
  const { button, instruction, checkDraft, requests } = await openDraft(page, (route, attempt) =>
    respond(route, attempt === 3 ? expanded : shorter));
  await instruction.fill("Simplify");
  await button("Preview changes").click();
  await button("Edit request").click();
  await expect(instruction).toHaveValue("Simplify");
  await instruction.fill("Merge steps");
  await button("Preview changes").click();
  await button("Apply changes").click();
  await checkDraft(shorter);
  await button("Refine plan").click();
  await instruction.fill("Add a review");
  await button("Preview changes").click();
  await button("Apply changes").click();
  await checkDraft(expanded);
  expect(requests).toEqual([
    { instruction: "Simplify", steps: draft },
    { instruction: "Merge steps", steps: draft },
    { instruction: "Add a review", steps: shorter },
  ]);
  await button("Undo changes").click();
  await checkDraft(shorter);
  await expect(button("Undo changes")).toBeHidden();
});

test("a double click on apply cannot start a task, and manual edits retire undo", async ({ page }) => {
  const { button, instruction, checkDraft, preview } = await openDraft(page, route => respond(route, expanded));
  await instruction.fill("Add a final review");
  await button("Preview changes").click();
  await button("Apply changes").dblclick();
  await checkDraft(expanded);
  await preview.getByRole("textbox", { name: "Step title 1" }).fill("Keep this manual edit");
  await expect(button("Undo changes")).toBeHidden();
});

test("long plans keep the last step readable, with controls in view and the goal preserved", async ({ page }) => {
  const steps = Array.from({ length: 8 }, (_, index) => ({
    title: "Review chapter " + (index + 1),
    description: "Read the chapter and check the supporting evidence. ".repeat(6).trim(),
  }));
  const { button, instruction, checkDraft, preview } = await openDraft(page, route => respond(route, steps));
  await instruction.fill("Split it into eight chapters");
  await button("Preview changes").click();
  const last = preview.getByText("Review chapter 8", { exact: true });
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expect(button("Apply changes")).toBeInViewport();
  await button("Apply changes").click();
  await checkDraft(steps);
  const field = preview.getByRole("textbox", { name: "Step title 8" });
  await field.scrollIntoViewIfNeeded();
  await expect(field).toBeInViewport();
  await expect(button("Confirm & run")).toBeInViewport();
  await expect(preview.getByRole("textbox", { name: "Task", exact: true })).toHaveValue(original.goal);
  expect(await preview.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await button("Close plan").click();
  const composer = page.getByRole("textbox", { name: "Message input", exact: true });
  await expect(composer).toBeVisible();
  await expect(composer).toHaveValue(original.goal);
});
