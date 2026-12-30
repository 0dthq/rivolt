import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// The parked series often answers after the page is already shown (it waits 4 s at most). The graph that arrives takes the room its placeholder
// had, so nothing under the card moves, whatever the answer holds.
// At 360 a tile's value can take a second line (content taller than the placeholder guessed), and with no sleeps the legend is empty.
for (const width of [360, 393, 1280, 1440]) {
  for (const parkedCase of ["overnight", "short", ...(width === 360 ? (["asleep", "never_slept"] as const) : [])] as const) {
    test(`a parked graph arriving after the page is shown moves nothing (${parkedCase}, ${width}${width < 900 ? ", phone" : ""})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubApi(page, { scenario: "parked", parkedCase, parkedDelayMs: 9_000, nowEndpoint: true, designPreview: ["now_parked_graph"] });
      await page.goto("/");
      await expect(page.getByTestId("now-parked-pending")).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 8_000 });
      const monthTop = () => page.getByTestId("now-month").evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
      await quiet(page, { held: /parked-series/ });
      const before = await monthTop();
      // The graph has not arrived yet: what was read is the page with the placeholder.
      await expect(page.getByTestId("now-parked-pending")).toBeVisible({ timeout: 1 });
      await expect(page.getByTestId("now-parked-graph")).toBeVisible({ timeout: 20_000 });
      await quiet(page);
      const after = await monthTop();
      expect(Math.abs(after - before), `month at ${before}, then ${after}`).toBeLessThanOrEqual(2);
    });
  }
}

// On a device's first load nothing is remembered: with the truck's state later than the page's wait, the placeholder is on screen, and the parked
// card that replaces it is the same height.
for (const width of [393, 768, 960, 1280]) {
  test(`a parked state arriving after the page is shown moves nothing (${width}${width < 900 ? ", phone" : ""})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
    await page.route(/\/api\/state\//, async (route) => {
      await new Promise((r) => setTimeout(r, 6_000));
      await route.fallback();
    });
    await page.goto("/");
    await expect(page.getByTestId("now-skeleton")).toBeVisible();
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 8_000 });
    const monthTop = () => page.getByTestId("now-month").evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
    await quiet(page, { held: /\/api\/state\// });
    const before = await monthTop();
    await expect(page.getByTestId("now-skeleton")).toBeVisible({ timeout: 1 });
    await expect(page.getByTestId("now-parked-graph")).toBeVisible({ timeout: 20_000 });
    await quiet(page);
    const after = await monthTop();
    expect(Math.abs(after - before), `month at ${before}, then ${after}`).toBeLessThanOrEqual(2);
  });
}
