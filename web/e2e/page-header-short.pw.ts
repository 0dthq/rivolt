import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// At Safari's aA 300% a phone is 131 x 232 CSS px. The page header (title and period, 80 to 100 px) pinned under the app bar, with the tab bar 57 px
// below, left a strip for the content (#1965). On a viewport that short the page header scrolls with the page; at 390 x 844 it stays pinned.
for (const path of ["/", "/money", "/activity"]) {
  test(`@webkit page header scrolls away on a 232 px viewport · ${path}`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ viewport: { width: 131, height: 232 }, colorScheme: "dark" });
    const page = await ctx.newPage();
    await stubApi(page);
    await page.goto(path);
    await expect(page.locator("[data-ui-header]")).toBeVisible();
    const pos = await page.evaluate(() => [
      getComputedStyle(document.querySelector("header")!).position,
      getComputedStyle(document.querySelector("[data-ui-header]")!).position,
    ]);
    expect(pos, "app bar pinned, page header not").toEqual(["sticky", "static"]);
    await page.evaluate(() => window.scrollTo(0, 400));
    await quiet(page);
    const top = await page.evaluate(() => document.querySelector("[data-ui-header]")!.getBoundingClientRect().bottom);
    expect(top, "the header scrolled out of sight").toBeLessThanOrEqual(0);
    const shot = info.outputPath("header-aa300.png");
    await page.screenshot({ path: shot });
    await info.attach("header-aa300", { path: shot, contentType: "image/png" });
  });
}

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
