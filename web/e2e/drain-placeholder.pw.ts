import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// The parked drain answer takes a few seconds on a cold load. Its placeholder
// is as tall as the card most people get, so the cards below stay put.
test("the parked drain card lands without pushing the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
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
  answer();
  const card = page.locator("#truck-drain");
  await expect(card).toBeVisible();
  const after = (await card.boundingBox())!.height;
  expect(Math.abs(after - before)).toBeLessThan(20);
});
