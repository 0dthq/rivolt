import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// A press that is under way while the tab's icon changes (the page it came from is still arriving) still counts. No click comes, in WebKit and in
// Chromium, when the node the press began on is gone by the time it ends, and the icon's shapes are replaced when its tab is selected or left.
test("@webkit a press on a tab counts when the tab's icon changes under it", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await stubApi(page, { signedIn: false, landing: true, demo: true, nowEndpoint: true });
  await page.goto("/demo/trips/plan");
  const plan = page.getByRole("link", { name: "Plan", exact: true });
  await expect(plan).toHaveAttribute("aria-current", "page");
  const icon = (await plan.locator("svg").boundingBox())!;
  await page.mouse.move(icon.x + icon.width / 2, icon.y + icon.height / 2);
  await page.mouse.down();
  // Now takes over between the press and the release.
  await page.getByRole("link", { name: "Now", exact: true }).evaluate((now: HTMLElement) => now.click());
  await expect(plan).not.toHaveAttribute("aria-current", "page");
  await page.mouse.up();
  await expect(page).toHaveURL(/\/demo\/trips\/plan/);
});
