import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// The parked drain answer takes a few seconds on a cold load. Its placeholder
// is as tall as the card most people get, so the cards below stay put.
// The card's text wraps differently at each width: phones from narrow to wide, and the two-column desktop.
for (const width of [360, 384, 390, 412, 430, 1100]) test(`the parked drain card lands without pushing the page at ${width} px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await stubApi(page, { drain: "ok" });
  let answer!: () => void;
  const held = new Promise<void>((ok) => (answer = ok));
  await page.route(/\/drain(\?|$)/, async (route) => {
    await held;
    await route.fallback();
  });
  await page.goto("/truck");
  const skeleton = page.getByTestId("drain-skeleton");
  const before = (await skeleton.boundingBox())!.height;
  // Its bars stack down the card: the same height with them side by side would be an empty-looking box.
  const first = (await skeleton.locator("[aria-hidden] > div").first().boundingBox())!;
  const last = (await skeleton.locator("[aria-hidden] > div").last().boundingBox())!;
  expect(last.y).toBeGreaterThan(first.y + first.height);
  expect(last.width).toBeGreaterThan(first.width);
  answer();
  const card = page.locator("#truck-drain");
  await expect(card).toBeVisible();
  const after = (await card.boundingBox())!.height;
  expect(Math.abs(after - before)).toBeLessThan(20);
});
