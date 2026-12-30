import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

// A plan the corrected charge does not cover says why, and where. All places and figures are made up.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };
const LINE = "In this cold you wouldn't reach Sample Fast Charge. Leave with more charge or add a stop.";

const route = { ...DEMO_PLAN.Routes[0], DestinationReached: false, ArrivalSoC: 0 };
const leg = { multiplier: 1.22, temp_c: -7, air_temp_c: -5 };
const PLAN = {
  ...DEMO_PLAN,
  Routes: [{ ...route, Waypoints: route.Waypoints.map((w, i) => (i === 2 ? { ...w, ArrivalSoC: 0 } : w)) }],
  weather_adjustment: { adjusted_arrival_soc: [0, 0], final_arrival_soc: 0, below_target: true, target_arrival_soc: 10, legs: [leg, leg], unreachable: { waypoint: 1, cause: "cold" } },
};

async function open(page: Page) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Weekend trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(PLAN)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Weekend trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await page.getByRole("button", { name: "Plan trip" }).click();
}

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
    test(`a plan the cold stops says so · ${name} · ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await open(page);
      // The phone says it in the sheet's peek, before anything is opened; a wider screen in the summary.
      const why = page.locator("[data-weather-unreachable]").filter({ visible: true }).first();
      await expect(why).toHaveText(LINE);
      await why.scrollIntoViewIfNeeded();
      await quiet(page);
      await expect(why).toBeInViewport();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/unreachable-${name}-${scheme}.png` });
      // Said once, also with the phone's sheet raised.
      if (name === "phone") {
        await why.click();
        await expect(page.locator("[data-plan-sheet]")).toHaveAttribute("data-snap", "full");
        await expect(page.locator("[data-weather-unreachable]").filter({ visible: true })).toHaveCount(1);
        await quiet(page);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/unreachable-open-${scheme}.png` });
      }
      await ctx.close();
    });
  }
}
