// TEMPORARY: fails on purpose to show that the slowed and WebKit jobs upload their traces. Removed before review.
import { expect, test } from "@playwright/test";

test("forced red @webkit", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#not-there")).toBeVisible({ timeout: 2000 });
});
