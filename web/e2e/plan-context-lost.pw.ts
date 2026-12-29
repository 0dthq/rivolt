import { expect, test } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A phone drops a background page's WebGL context. The planner's map must come back with it: a layer switched and a theme change in between must
// not take the trip view down. All figures are made up.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };

for (const flip of [true, false]) test(`the planner's map loses its WebGL context, a layer is switched${flip ? ", the theme flips" : ""}, the context returns · @webkit`, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load/.test(m.text())) errors.push(m.text().slice(0, 600)); });
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Weekend trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }] }));
  await page.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Weekend trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Plan trip" }).click();
  const map = page.locator("[data-trip-map]").first();
  await expect(map.locator(".rivolt-trip-card")).toBeVisible();
  await page.waitForTimeout(1000);
  await map.locator("canvas").first().evaluate((c: HTMLCanvasElement) => {
    const ext = (c.getContext("webgl2") ?? c.getContext("webgl"))!.getExtension("WEBGL_lose_context")!;
    (window as unknown as { lost: unknown }).lost = ext;
    ext.loseContext();
  });
  await page.waitForTimeout(300);
  const chips = map.locator("xpath=..").locator("[data-map-chips] button[aria-pressed]");
  for (let i = 0; i < Math.min(await chips.count(), 3); i++) { await chips.nth(i).click(); await page.waitForTimeout(300); }
  if (flip) await page.emulateMedia({ colorScheme: "light" });
  await page.waitForTimeout(500);
  await page.evaluate(() => (window as unknown as { lost: { restoreContext: () => void } }).lost.restoreContext());
  await page.waitForTimeout(1500);
  if (process.env.SHOTS_DIR) await map.screenshot({ path: `${process.env.SHOTS_DIR}/plan-${flip ? "flipped" : "same"}.png` });
  await expect(page.getByText("Trip view crashed")).toHaveCount(0);
  await expect(map.locator(".rivolt-trip-card").first()).toBeVisible();
  expect(errors).toEqual([]);
});
