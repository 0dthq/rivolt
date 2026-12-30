import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// Measuring only: what a person sees when the truck's state takes 6 s and the sleep record does not.
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, colorScheme: "dark" });
test("phone stills of a slow first load", async ({ page }) => {
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  await page.route(/\/api\/state\//, async (route) => {
    await new Promise((r) => setTimeout(r, 6_500));
    await route.fallback();
  });
  await page.goto("/");
  await page.waitForFunction(() => !!document.querySelector('[data-testid="now-month"]') && !document.documentElement.hasAttribute("data-settling"), null, { timeout: 15_000 });
  await page.screenshot({ path: `stills/${process.env.STILL}-1-shown.png`, fullPage: true });
  await expect(page.getByTestId("now-parked-graph")).toBeVisible({ timeout: 20_000 });
  await quiet(page);
  await page.screenshot({ path: `stills/${process.env.STILL}-2-card-in.png`, fullPage: true });
});
