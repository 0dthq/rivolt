import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// The parked series often answers after the page is already shown (it waits 4 s at most). The graph that arrives takes the room its placeholder
// had, so nothing under the card moves, whatever the answer holds.
// At 360 the overnight tiles and projection take more lines: content taller than the placeholder guessed.
for (const width of [360, 393, 1280, 1440]) {
  for (const parkedCase of ["overnight", "short"] as const) {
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
