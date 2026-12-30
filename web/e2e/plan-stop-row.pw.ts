import { expect, test } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

// The phone's itinerary with a stop whose price isn't known, weather on the way, and an end named with a comma inside its brackets. All made up.
const SHOTS = process.env.SHOTS_DIR;
const END = "Sample Store (Pine Hollow, CO) [Example Charging]";
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt(END, 36.17, -115.14), extra_stops: [], overnight_flags: [] };
const route = DEMO_PLAN.Routes[0];
const cost = DEMO_PLAN.costs[0];
const PLAN = {
  ...DEMO_PLAN,
  Routes: [{ ...route, Waypoints: route.Waypoints.map((w, i) => (i === route.Waypoints.length - 1 ? { ...w, Name: END } : w)) }],
  costs: [{ ...cost, dcfc_spend_low: 0, dcfc_spend_high: 0, priced_stops: 0, unpriced_stops: 1, estimate_basis: "none", breakdown: [{ ...cost.breakdown[0], price: null, cost_low: null, cost_high: null }] }],
  weather_adjustment: { adjusted_arrival_soc: [34, 18], final_arrival_soc: 18, below_target: false, target_arrival_soc: 10, legs: [{ multiplier: 1.1, temp_c: -1 }, { multiplier: 1.1, temp_c: 1 }] },
};

test("phone: a stop with no known price, the weather credit and a name with brackets @webkit", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "dark", deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Weekend trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(PLAN)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Weekend trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Plan trip" }).click();

  await expect(page.locator("[data-plan-sheet-title]")).toHaveText("Los Angeles → Sample Store");
  await expect(page.locator("[data-plan-bar]")).toContainText(/Los Angeles → Sample Store\s*· Leaves now/);
  await page.locator("[data-plan-sheet] button").first().click();
  const row = page.locator("[data-plan-timeline] li[data-kind=stop]");
  await expect(row).toContainText("25 min");
  await expect(row).not.toContainText("—");
  const temp = row.locator("[data-leg-weather]");
  await expect(temp).toHaveText("30°F");

  if (SHOTS) {
    await row.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await quiet(page, { stillFor: 600 });
    await page.screenshot({ path: `${SHOTS}/stop-row-top.png` });
  }
  const credit = page.locator("[data-plan-sheet] [data-weather-credit]");
  await credit.scrollIntoViewIfNeeded();
  await quiet(page, { stillFor: 600 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/stop-row.png` });
  // On the line of the charge time, and the box under the credit keeps its distance.
  const mid = (b: { y: number; height: number } | null) => b!.y + b!.height / 2;
  expect(Math.abs(mid(await temp.boundingBox()) - mid(await row.getByText(/^25/).last().boundingBox()))).toBeLessThan(6);
  const link = (await credit.boundingBox())!;
  const save = (await page.getByRole("button", { name: /saved trip|Save trip/ }).first().locator("xpath=ancestor::div[contains(@class,'border')][1]").boundingBox())!;
  expect(save.y - (link.y + link.height)).toBeGreaterThanOrEqual(12);
  await ctx.close();
});
