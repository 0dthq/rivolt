import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
test("DA tab 375x548 mutate=False", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 548 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  await expect(page.locator("[data-plan-form]")).toBeVisible();
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.evaluate(() => window.scrollTo(0, 70));
  const shots = process.env.PLAN_V2_SHOTS || path.join(process.cwd(), "e2e", "__screenshots__");
  fs.mkdirSync(shots, { recursive: true });
  
  // Mid-scroll the row is solid from above the button to the tab bar: no gap under it, room above it for a slider thumb's glow, and what is at
  // each point of that band is the row itself.
  const band = await page.evaluate(() => {
    const r = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
    const btn = document.querySelector("[data-plan-submit] button")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll("nav")).pop()!.getBoundingClientRect();
    const hits = [0.1, 0.5, 0.9].flatMap((fx) => [r.top + 1, (r.top + btn.top) / 2, btn.bottom + 2, tabs.top - 2].map((y) => !!document.elementFromPoint(r.left + r.width * fx, y)?.closest("[data-plan-submit]")));
    return { gapBelow: tabs.top - r.bottom, roomAbove: btn.top - r.top, hits };
  });
  expect(band.gapBelow).toBeLessThanOrEqual(1);
  expect(band.roomAbove).toBeGreaterThanOrEqual(14);
  expect(band.hits.every(Boolean), JSON.stringify(band)).toBe(true);
  await page.getByRole("button", { name: "Swap From and To" }).focus();
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    // The browser scrolls a tabbed-to field into view after the key press, and WebKit under load can take a few frames to do it: read the position
    // again until it has settled (a field that stays under the button never settles and fails at the timeout).
    const read = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector("[data-plan-form]");
      if (!el || !form?.contains(el) || el.closest("[data-plan-submit]")) return null;
      const r = el.getBoundingClientRect();
      const row = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, top: r.top, bottom: r.bottom, rowTop: row.top };
    });
    const at = await read();
    if (!at) { if (seen > 3) break; continue; }
    seen++;
    await expect
      .poll(async () => {
        const now = await read();
        return !now || (now.bottom <= now.rowTop + 0.5 && now.top >= 0);
      }, { message: `${at.name} stays above the button row (ends ${at.bottom}, row starts ${at.rowTop})` })
      .toBe(true);
  }
  expect(seen).toBeGreaterThan(3);
});

test("DA tab 375x548 mutate=True", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 548 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  await expect(page.locator("[data-plan-form]")).toBeVisible();
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.addStyleTag({ content: ":root [data-plan-form] :is(input, select, textarea, button, a, [tabindex]) { scroll-margin-bottom: 0 !important; }" });
  await page.evaluate(() => window.scrollTo(0, 70));
  const shots = process.env.PLAN_V2_SHOTS || path.join(process.cwd(), "e2e", "__screenshots__");
  fs.mkdirSync(shots, { recursive: true });
  
  // Mid-scroll the row is solid from above the button to the tab bar: no gap under it, room above it for a slider thumb's glow, and what is at
  // each point of that band is the row itself.
  const band = await page.evaluate(() => {
    const r = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
    const btn = document.querySelector("[data-plan-submit] button")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll("nav")).pop()!.getBoundingClientRect();
    const hits = [0.1, 0.5, 0.9].flatMap((fx) => [r.top + 1, (r.top + btn.top) / 2, btn.bottom + 2, tabs.top - 2].map((y) => !!document.elementFromPoint(r.left + r.width * fx, y)?.closest("[data-plan-submit]")));
    return { gapBelow: tabs.top - r.bottom, roomAbove: btn.top - r.top, hits };
  });
  expect(band.gapBelow).toBeLessThanOrEqual(1);
  expect(band.roomAbove).toBeGreaterThanOrEqual(14);
  expect(band.hits.every(Boolean), JSON.stringify(band)).toBe(true);
  await page.getByRole("button", { name: "Swap From and To" }).focus();
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    // The browser scrolls a tabbed-to field into view after the key press, and WebKit under load can take a few frames to do it: read the position
    // again until it has settled (a field that stays under the button never settles and fails at the timeout).
    const read = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector("[data-plan-form]");
      if (!el || !form?.contains(el) || el.closest("[data-plan-submit]")) return null;
      const r = el.getBoundingClientRect();
      const row = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, top: r.top, bottom: r.bottom, rowTop: row.top };
    });
    const at = await read();
    if (!at) { if (seen > 3) break; continue; }
    seen++;
    await expect
      .poll(async () => {
        const now = await read();
        return !now || (now.bottom <= now.rowTop + 0.5 && now.top >= 0);
      }, { message: `${at.name} stays above the button row (ends ${at.bottom}, row starts ${at.rowTop})` })
      .toBe(true);
  }
  expect(seen).toBeGreaterThan(3);
});

test("DA tab 393x659 mutate=False", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  await expect(page.locator("[data-plan-form]")).toBeVisible();
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.evaluate(() => window.scrollTo(0, 70));
  const shots = process.env.PLAN_V2_SHOTS || path.join(process.cwd(), "e2e", "__screenshots__");
  fs.mkdirSync(shots, { recursive: true });
  
  // Mid-scroll the row is solid from above the button to the tab bar: no gap under it, room above it for a slider thumb's glow, and what is at
  // each point of that band is the row itself.
  const band = await page.evaluate(() => {
    const r = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
    const btn = document.querySelector("[data-plan-submit] button")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll("nav")).pop()!.getBoundingClientRect();
    const hits = [0.1, 0.5, 0.9].flatMap((fx) => [r.top + 1, (r.top + btn.top) / 2, btn.bottom + 2, tabs.top - 2].map((y) => !!document.elementFromPoint(r.left + r.width * fx, y)?.closest("[data-plan-submit]")));
    return { gapBelow: tabs.top - r.bottom, roomAbove: btn.top - r.top, hits };
  });
  expect(band.gapBelow).toBeLessThanOrEqual(1);
  expect(band.roomAbove).toBeGreaterThanOrEqual(14);
  expect(band.hits.every(Boolean), JSON.stringify(band)).toBe(true);
  await page.getByRole("button", { name: "Swap From and To" }).focus();
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    // The browser scrolls a tabbed-to field into view after the key press, and WebKit under load can take a few frames to do it: read the position
    // again until it has settled (a field that stays under the button never settles and fails at the timeout).
    const read = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector("[data-plan-form]");
      if (!el || !form?.contains(el) || el.closest("[data-plan-submit]")) return null;
      const r = el.getBoundingClientRect();
      const row = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, top: r.top, bottom: r.bottom, rowTop: row.top };
    });
    const at = await read();
    if (!at) { if (seen > 3) break; continue; }
    seen++;
    await expect
      .poll(async () => {
        const now = await read();
        return !now || (now.bottom <= now.rowTop + 0.5 && now.top >= 0);
      }, { message: `${at.name} stays above the button row (ends ${at.bottom}, row starts ${at.rowTop})` })
      .toBe(true);
  }
  expect(seen).toBeGreaterThan(3);
});

test("DA tab 393x659 mutate=True", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  await expect(page.locator("[data-plan-form]")).toBeVisible();
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.addStyleTag({ content: ":root [data-plan-form] :is(input, select, textarea, button, a, [tabindex]) { scroll-margin-bottom: 0 !important; }" });
  await page.evaluate(() => window.scrollTo(0, 70));
  const shots = process.env.PLAN_V2_SHOTS || path.join(process.cwd(), "e2e", "__screenshots__");
  fs.mkdirSync(shots, { recursive: true });
  
  // Mid-scroll the row is solid from above the button to the tab bar: no gap under it, room above it for a slider thumb's glow, and what is at
  // each point of that band is the row itself.
  const band = await page.evaluate(() => {
    const r = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
    const btn = document.querySelector("[data-plan-submit] button")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll("nav")).pop()!.getBoundingClientRect();
    const hits = [0.1, 0.5, 0.9].flatMap((fx) => [r.top + 1, (r.top + btn.top) / 2, btn.bottom + 2, tabs.top - 2].map((y) => !!document.elementFromPoint(r.left + r.width * fx, y)?.closest("[data-plan-submit]")));
    return { gapBelow: tabs.top - r.bottom, roomAbove: btn.top - r.top, hits };
  });
  expect(band.gapBelow).toBeLessThanOrEqual(1);
  expect(band.roomAbove).toBeGreaterThanOrEqual(14);
  expect(band.hits.every(Boolean), JSON.stringify(band)).toBe(true);
  await page.getByRole("button", { name: "Swap From and To" }).focus();
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    // The browser scrolls a tabbed-to field into view after the key press, and WebKit under load can take a few frames to do it: read the position
    // again until it has settled (a field that stays under the button never settles and fails at the timeout).
    const read = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector("[data-plan-form]");
      if (!el || !form?.contains(el) || el.closest("[data-plan-submit]")) return null;
      const r = el.getBoundingClientRect();
      const row = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, top: r.top, bottom: r.bottom, rowTop: row.top };
    });
    const at = await read();
    if (!at) { if (seen > 3) break; continue; }
    seen++;
    await expect
      .poll(async () => {
        const now = await read();
        return !now || (now.bottom <= now.rowTop + 0.5 && now.top >= 0);
      }, { message: `${at.name} stays above the button row (ends ${at.bottom}, row starts ${at.rowTop})` })
      .toBe(true);
  }
  expect(seen).toBeGreaterThan(3);
});

