import { expect, test, type Locator } from "@playwright/test";

test("both model picker views align with the trigger above a multiline draft toolbar", async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/studio?thread=new");
  const chip = page.getByRole("button", { name: /^Model and reasoning effort · / });
  const panel = page.getByRole("dialog", { name: "Model and reasoning effort" });
  const field = page.getByRole("textbox", { name: "Message input" });
  const draft = "Compare these two plans.\nList their trade-offs.\nRecommend one.";
  await field.fill(draft);
  const face = chip.locator("span").first();
  expect(await face.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBe(isMobile ? 13.5 : 14);
  const id = await chip.getAttribute("aria-controls");
  const transitions: string[] = [];
  await page.exposeFunction("notePickerTransition", (part: string) => transitions.push(part));
  await page.evaluate(id => {
    const { notePickerTransition } = window as typeof window & {
      notePickerTransition: (name: string) => Promise<number>;
    };
    document.addEventListener("transitionrun", event => {
      if (event.propertyName !== "transform" || !(event.target instanceof Element)) return;
      const target = event.target;
      if (target.closest('[role="dialog"]')?.id !== id) return;
      const part = target.id === id ? "panel" : target.querySelector('[role="listbox"]') ? "list" : "controls";
      void notePickerTransition(part);
    });
  }, id);

  const expectAlignedWithTrigger = async () => {
    await expect.poll(async () => {
      const [menu, trigger] = await Promise.all([panel.boundingBox(), chip.boundingBox()]);
      if (!menu || !trigger) return Infinity;
      return Math.max(
        Math.abs(trigger.y - (menu.y + menu.height) - 6),
        Math.abs(menu.x + menu.width - (trigger.x + trigger.width)),
      );
    }).toBeLessThanOrEqual(1);
  };

  await chip.click();
  await expect.poll(() => transitions.includes("panel")).toBe(true);
  await expectAlignedWithTrigger();
  await panel.getByRole("button", { name: /^Select model · / }).click();
  await expect(panel.getByRole("listbox")).toBeVisible();
  await expect.poll(() => transitions.includes("list")).toBe(true);
  await expectAlignedWithTrigger();
  await panel.getByRole("option", { name: "DeepSeek Pro", exact: true }).click();
  await expect(panel.getByRole("slider")).toBeVisible();
  const opens = transitions.filter(part => part === "panel").length;
  await page.keyboard.press("Escape");
  await expect.poll(() => transitions.filter(part => part === "panel").length).toBeGreaterThan(opens);
  await expect(chip).toBeFocused();
  await expect(field).toHaveValue(draft);
});

async function sampleRail(slider: Locator) {
  return slider.evaluateHandle(input => {
    const rail = input.previousElementSibling!;
    const fill = rail.firstElementChild!;
    const thumb = fill.firstElementChild!;
    function measure() {
      const r = rail.getBoundingClientRect(), f = fill.getBoundingClientRect(), t = thumb.getBoundingClientRect();
      return {
        fraction: (f.width - t.width) / (r.width - t.width),
        seam: Math.max(Math.abs(t.right - f.right), Math.abs(t.top - r.top), Math.abs(t.bottom - r.bottom),
          Math.abs(f.top - r.top), Math.abs(f.bottom - r.bottom), Math.abs(f.left - r.left), Math.abs(t.height - t.width)),
      };
    }
    const frames: ReturnType<typeof measure>[] = [];
    let frame = 0;
    function sample() {
      frames.push(measure());
      frame = requestAnimationFrame(sample);
    }
    return { measure, start: sample, stop: () => { cancelAnimationFrame(frame); return frames; } };
  });
}

test("the visible thumb meets the fill and rail at every stop and while dragging", async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/studio?thread=new");
  const chip = page.getByRole("button", { name: /^Model and reasoning effort · / });
  await chip.click();
  const slider = page.getByRole("slider", { name: "Reasoning effort" });
  await expect(slider).toBeVisible();
  const stops = Number(await slider.getAttribute("max"));
  expect(stops).toBeGreaterThanOrEqual(2);
  if (isMobile) {
    for (const target of [chip, slider]) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
  }
  const samples = await sampleRail(slider);
  const settled = async (value: number) => {
    await expect(slider).toHaveValue(String(value));
    await expect.poll(async () => (await samples.evaluate(s => s.measure())).fraction).toBeCloseTo(value / stops, 2);
    expect((await samples.evaluate(s => s.measure())).seam).toBeLessThanOrEqual(0.25);
  };
  await slider.press("Home");
  await settled(0);
  const middle = Math.floor(stops / 2);
  for (let step = 0; step < middle; step++) await slider.press("ArrowRight");
  await settled(middle);
  await slider.press("End");
  await settled(stops);

  const box = (await slider.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 2, y);
  await page.mouse.down();
  await samples.evaluate(s => s.start());
  await page.mouse.move(box.x + 2, y);
  await settled(0);
  await page.mouse.up();
  const frames = await samples.evaluate(s => s.stop());
  expect(frames.some(f => f.fraction > 0.05 && f.fraction < 0.95)).toBe(true);
  expect(Math.max(...frames.map(f => f.seam))).toBeLessThanOrEqual(0.25);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await slider.press("End");
  await settled(stops);
  const activeAnimations = await slider.evaluate(el =>
    el.previousElementSibling!.getAnimations({ subtree: true }).filter(a => a.playState === "running").length);
  expect(activeAnimations).toBe(0);
  await samples.dispose();
});
