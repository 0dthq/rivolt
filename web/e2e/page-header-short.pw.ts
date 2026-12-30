import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// On a 390 x 844 phone the page header (title and period) stays pinned under the app bar.
test("@webkit page header stays pinned on a 390 px iPhone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page);
  await page.goto("/money");
  await expect(page.locator("[data-ui-header]")).toBeVisible();
  const pos = await page.evaluate(() => [
    getComputedStyle(document.querySelector("header")!).position,
    getComputedStyle(document.querySelector("[data-ui-header]")!).position,
  ]);
  expect(pos).toEqual(["sticky", "sticky"]);
});

// The title sits straight on the page, at the cards' left edge. It gets a solid backing only while it is stuck with content scrolling under it.
for (const scheme of ["light", "dark"] as const) {
  test(`@webkit page title has no frame at rest and a backing while stuck · iphone · ${scheme}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
    const page = await ctx.newPage();
    await stubApi(page);
    await page.goto("/money");
    await expect(page.locator("section header h2").first()).toBeVisible();
    const look = () =>
      page.evaluate(() => {
        const header = document.querySelector("[data-ui-header]")!;
        const back = getComputedStyle(header, "::before");
        return {
          left: [header.querySelector("h1")!.getBoundingClientRect().left, document.querySelector("section header h2")!.closest("section")!.getBoundingClientRect().left],
          own: getComputedStyle(header).backgroundColor,
          backing: back.content === "none" ? "none" : back.backgroundColor,
        };
      });
    const rest = await look();
    expect(rest.left[0]).toBeCloseTo(rest.left[1], 0);
    expect(rest.own).toBe("rgba(0, 0, 0, 0)");
    expect(rest.backing).toBe("none");
    await page.evaluate(() => window.scrollTo(0, 300));
    await expect(page.locator("[data-ui-header][data-stuck]")).toBeVisible();
    expect((await look()).backing, "opaque while stuck").not.toMatch(/none|transparent|rgba\([^)]*, 0(\.\d+)?\)|\/ 0/);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(page.locator("[data-ui-header][data-stuck]")).toHaveCount(0);
    await ctx.close();
  });
}

// Under 320 px of height the title scrolls away with the page, so it must draw no backing.
test("@webkit a very short screen draws no title backing after a scroll · iphone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 262, height: 300 } });
  const page = await ctx.newPage();
  await stubApi(page);
  await page.goto("/money");
  await expect(page.locator("section header h2").first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect(page.locator("[data-ui-header][data-stuck]")).toHaveCount(1);
  const look = await page.evaluate(() => {
    const header = document.querySelector("[data-ui-header]")!;
    return [getComputedStyle(header).position, getComputedStyle(header, "::before").content];
  });
  expect(look).toEqual(["static", "none"]);
  await ctx.close();
});
