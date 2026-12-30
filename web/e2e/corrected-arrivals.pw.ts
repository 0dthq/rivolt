import { expect, test, type Page } from "@playwright/test";
import { quiet } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

// A corrected plan shows the corrected charge everywhere, and words a longer charge and an unreached stop. All figures are made up.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };

const route = DEMO_PLAN.Routes[0];
const leg = { multiplier: 1.12, temp_c: -7, air_temp_c: -5 };
const adj = { below_target: false, target_arrival_soc: 10, legs: [leg, leg] };
const times = ["2026-10-20T15:00:00Z", "2026-10-20T17:00:00Z", "2026-10-20T19:05:00Z"];
const plan = (waypoints: Record<string, unknown>[], over: object, weather: object) => ({
  ...DEMO_PLAN,
  Routes: [{ ...route, ...over, Waypoints: route.Waypoints.map((w, i) => ({ ...w, ...waypoints[i] })) }],
  weather_adjustment: { ...adj, ...weather },
});

const LONGER = plan(
  [
    { DepartureTimeUTC: times[0] },
    { ArrivalTimeUTC: times[1], ArrivalSoC: 31, PlannedArrivalSoC: 38, DepartureSoC: 72, ChargeLonger: "cold" },
    { ArrivalTimeUTC: times[2], ArrivalSoC: 17, PlannedArrivalSoC: 24, DepartureSoC: 17 },
  ],
  { ArrivalSoC: 17 },
  { adjusted_arrival_soc: [31, 17], final_arrival_soc: 17 },
);
const RAISED = plan(
  [
    { DepartureSoC: 90, DepartureTimeUTC: times[0] },
    { ArrivalTimeUTC: times[1], ArrivalSoC: 18, PlannedArrivalSoC: 28, DepartureSoC: 74, PlannedDepartureSoC: 62, ChargeLonger: "cold" },
    { ArrivalTimeUTC: times[2], ArrivalSoC: 10, DepartureSoC: 10 },
  ],
  { ArrivalSoC: 10 },
  { adjusted_arrival_soc: [18, 10.6], final_arrival_soc: 10.6 },
);
const SHORT = plan(
  [
    { DepartureTimeUTC: times[0] },
    { ArrivalSoC: null, DepartureSoC: null, ChargeDurationSec: null, NotReached: true },
    { ArrivalSoC: null, DepartureSoC: null, ChargeDurationSec: null, NotReached: true },
  ],
  { DestinationReached: false, ArrivalSoC: 0 },
  { adjusted_arrival_soc: [0, 0], final_arrival_soc: 0, below_target: true, unreachable: { waypoint: 1, cause: "cold" } },
);

async function open(page: Page, body: unknown) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Weekend trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(body)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Weekend trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.locator("[data-plan-hero]").first()).toBeAttached();
}

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
    for (const [kind, body] of [["longer", LONGER], ["raised", RAISED], ["short", SHORT]] as const) {
      test(`corrected plan · ${kind} · ${name} · ${scheme}`, async ({ browser }) => {
        const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
        const page = await ctx.newPage();
        await open(page, body);
        const list = page.locator("[data-plan-timeline]").first();
        if (kind === "longer") {
          await expect(list).toContainText("Charge to 72%");
          await expect(list).toContainText("25 min, longer in this cold");
          await expect(list).toContainText("or later");
          await expect(list).not.toContainText("38%");
        } else if (kind === "raised") {
          await expect(list.locator("[data-charge-raised]")).toHaveText("Charge to 74% instead of 62%: cold");
          await expect(list).toContainText("25 min or more");
          await expect(list).toContainText("or later");
          await expect(page.locator("[data-weather-unreachable]")).toHaveCount(0);
        } else {
          await expect(list.locator("[data-not-reached]")).toHaveCount(2);
          await expect(list).not.toContainText("65%");
          await expect(page.locator("[data-plan-arrive]").first()).toHaveText("Not reached");
        }
        if (SHOTS) {
          // The phone's sheet starts low: show the top of it, then the stops.
          await quiet(page);
          await page.screenshot({ path: `${SHOTS}/${kind}-${name}-${scheme}.png` });
          const handle = page.locator("[data-plan-sheet] button").first();
          if (name === "phone") await handle.click();
          await list.locator("li").nth(1).scrollIntoViewIfNeeded();
          await quiet(page);
          await page.screenshot({ path: `${SHOTS}/${kind}-${name}-${scheme}-stops.png` });
        }
        await ctx.close();
      });
    }
  }
}
