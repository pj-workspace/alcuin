import { expect, type Page } from "@playwright/test";

/** Phone Studio keeps workspace preferences in its navigation drawer. */
export async function changeStudioPreferences(page: Page, ...buttonNames: string[]) {
  const mobile = await page.evaluate(() => matchMedia("(max-width: 820px)").matches);
  const toggle = page.locator("header").getByRole("button", { name: /^(Toggle sidebar|切换侧栏)$/ });
  if (mobile) {
    await expect(page.locator(".workspace-frame[data-initial-sidebar]")).toHaveCount(0);
    if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  }
  for (const name of buttonNames) await page.getByRole("button", { name, exact: true }).click();
  if (mobile) await toggle.click();
}
