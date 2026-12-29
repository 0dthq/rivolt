import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A several-day trip says one arrival time a day, each stop's time on the stop's own clock, "or more" wherever a longer charge makes a figure
// the least it could be, and warns under a day that arrives under the target. All places and figures are made up.
const SHOTS = process.env.SHOTS_DIR ?? path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Oklahoma City", 35.47, -97.52), destination: pt("Flagstaff", 35.2, -111.65), extra_stops: [pt("Albuquerque", 35.08, -106.65)], overnight_flags: [true] };
const ZONES: Record<string, string> = { "-97.52": "America/Chicago", "-103.72": "America/Denver", "-106.65": "America/Denver" };

const [start, stop, end] = DEMO_PLAN.Routes[0].Waypoints;
// The planner's times are from 7 minutes before the departure the day has (a leg kept from an earlier request).
const route = {
  ...DEMO_PLAN.Routes[0],
  ArrivalSoC: 14,
  TotalTripDurationSec: 36000,
  Waypoints: [
    { ...start, Latitude: 35.47, Longitude: -97.52, DepartureTimeUTC: "2027-01-20T12:53:00Z" },
    { ...stop, Name: "Sample Charger, Tucumcari", Latitude: 35.17, Longitude: -103.72, ArrivalTimeUTC: "2027-01-20T18:53:00Z", DepartureTimeUTC: "2027-01-20T19:14:00Z", ArrivalSoC: 30, DepartureSoC: 80, PlannedArrivalSoC: 36, ChargeLonger: "cold" },
    { ...end, Latitude: 35.08, Longitude: -106.65, ArrivalTimeUTC: "2027-01-20T22:53:00Z", ArrivalSoC: 14, PlannedArrivalSoC: 22 },
  ],
};
const leg = { multiplier: 1.15, temp_c: -3, air_temp_c: -1 };
const day = (index: number, from: string, to: string) => ({
  index,
  plan: { ...DEMO_PLAN, Routes: [route] },
  depart_at: "2027-01-20T13:00:00Z",
  arrive_at: "2027-01-20T22:53:00Z",
  start_tz: "America/Chicago",
  end_tz: "America/Denver",
  start: { latitude: 35.47, longitude: -97.52, label: from },
  end: { latitude: 35.08, longitude: -106.65, label: to },
  departure_soc: 80,
  arrival_soc: 14,
  destination_reached: true,
  soc_below_limit: false,
  weather_adjustment: { adjusted_arrival_soc: [30, 14], final_arrival_soc: 14, below_target: true, target_arrival_soc: 20, legs: [leg, leg] },
  costs: DEMO_PLAN.costs,
  ...(index === 1 ? { overnight: { name: to, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
});
const BODY = { days: [day(1, "Oklahoma City", "Albuquerque"), day(2, "Albuquerque", "Flagstaff")], total: { distance_meters: 1_400_000, drive_duration_sec: 43_000, charging_duration_sec: 6_540 }, tz: "America/Chicago" };

for (const v of [
  { n: "iphone", vp: { width: 390, height: 844 } },
  { n: "desktop", vp: { width: 1280, height: 900 } },
  // The plan names each stop's zone: nothing is asked for the stop.
  { n: "zones-sent", vp: { width: 1280, height: 900 }, sent: true },
]) {
  test(`@webkit several days: one arrival time, each stop's clock, "or more" · ${v.n}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: v.vp, timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    await stubApi(page, { designPreview: ["plan_v2"] });
    const asked: string[] = [];
    await page.route("**/api/trips/zones", (r) => {
      const lons = (r.request().postDataJSON() as { points: { lon: number }[] }).points.map((p) => String(p.lon));
      asked.push(...lons);
      return v.sent && lons.includes("-103.72") ? r.fulfill({ status: 429, json: { error: "x" } }) : r.fulfill({ json: { zones: lons.map((l) => ZONES[l] ?? "") } });
    });
    const named = { ...BODY, days: BODY.days.map((d) => ({ ...d, plan: { ...d.plan, Routes: [{ ...route, Waypoints: route.Waypoints.map((w) => ({ ...w, Zone: ZONES[String(w.Longitude)] })) }] } })) };
    await page.route("**/api/trips/plan-multiday", (r) => r.fulfill({ json: v.sent ? named : BODY }));
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-days", name: "Out west", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }] }));
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /Out west/ }).click();
    const planner = page.getByRole("tab", { name: "Planner" });
    if ((await planner.getAttribute("aria-selected")) !== "true") await planner.click();
    await page.getByRole("button", { name: "Plan 2-day trip" }).click();

    const card = page.locator("[data-day-card]").first();
    // 22:53 moved by the 7 minutes: 4:00 PM where the day ends, in the header, the night, the figures and the list.
    await expect(card).toContainText("arrive 4:00 PM MST or later at 14%");
    await expect(page.locator("[data-overnight-row]")).toContainText("Arrive 4:00 PM MST or later at 14%");
    await expect(card.getByText("4:00 PM MST or later · 14%")).toBeVisible();
    await expect(card.locator("[data-plan-timeline] li").last()).toContainText("4:00 PM or later");
    // The stop is in New Mexico: the list says where the clock changes, then writes the stop's own times.
    await expect(card.locator("[data-zone-change]")).toHaveText("Mountain Time · clocks go back 1 hour");
    await expect(card.locator("[data-plan-timeline] li[data-kind='stop'] [data-stay-times]")).toContainText("12:00 PM");
    await expect(card).toContainText("10h or more");
    await expect(card).toContainText(/1 stop · \d+ min or more/);
    await expect(page.getByText("109 min or more")).toBeVisible();
    await expect(card.locator("[data-low-point]")).toContainText("with only 14%");
    if (v.sent) expect(asked).not.toContain("-103.72"); // the plan named the stop's zone
    await card.screenshot({ path: path.join(SHOTS, `multiday-times-${v.n}.png`) });
    await ctx.close();
  });
}
