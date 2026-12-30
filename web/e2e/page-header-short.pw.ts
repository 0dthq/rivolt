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

// The title bar is framed like the cards: rounded, its text in line with theirs, and solid behind the frame's corners.
for (const scheme of ["light", "dark"] as const) {
  test(`@webkit page header frame matches the cards · iphone · ${scheme}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: scheme });
    const page = await ctx.newPage();
    await stubApi(page);
    await page.goto("/money");
    await expect(page.locator("section header h2").first()).toBeVisible();
    const got = await page.evaluate(() => {
      const header = document.querySelector("[data-ui-header]")!;
      const card = document.querySelector("section header h2")!.closest("section")!;
      const frame = getComputedStyle(header, "::before");
      return {
        radius: [frame.borderTopLeftRadius, getComputedStyle(card).borderTopLeftRadius],
        border: [frame.borderTopWidth, frame.borderTopColor, getComputedStyle(card).borderTopWidth, getComputedStyle(card).borderTopColor],
        text: [header.querySelector("h1")!.getBoundingClientRect().left, card.querySelector("h2")!.getBoundingClientRect().left],
        backing: getComputedStyle(header).backgroundColor,
      };
    });
    expect(got.radius[0]).toBe(got.radius[1]);
    expect(got.radius[0]).not.toBe("0px");
    expect(got.border.slice(0, 2)).toEqual(got.border.slice(2));
    expect(got.text[0]).toBeCloseTo(got.text[1], 0);
    expect(got.backing, "an opaque colour behind the corners").not.toMatch(/transparent|rgba\([^)]*, 0(\.\d+)?\)|\/ 0/);
  });
}
