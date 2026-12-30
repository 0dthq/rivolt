import { expect, test } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

// Two pins the person dropped are both labelled "A place you chose": the Via rows' buttons still tell them apart by position (#1655), and a stop of the
// person's own is headed "Your stop" on the map, not "Charging stop" (#1656).
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [] };
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });

test("Via rows: two dropped pins have different accessible button names", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page);
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Old trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(DEMO_PLAN)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.getByText(/Sample Fast Charge, Barstow/).first()).toBeVisible();
  await quiet(page);
  const map = page.locator("[data-plan-area='map'] .maplibregl-map").first();
  const mb = (await map.boundingBox())!;
  for (const [fx, fy] of [[0.3, 0.6], [0.7, 0.5]]) {
    await expect(async () => {
      await page.mouse.click(mb.x + mb.width * fx, mb.y + mb.height * fy, { button: "right" });
      await expect(page.getByRole("button", { name: "Add as a stop" })).toBeVisible({ timeout: 1500 });
    }).toPass({ timeout: 10_000 });
    await page.getByRole("button", { name: "Add as a stop" }).click();
    await quiet(page);
  }
  await page.getByRole("button", { name: /More options/ }).first().click();
  const moves = page.getByRole("button", { name: /^Move stop \d of 2, A place you chose, (earlier|later)$/ });
  await expect(moves).toHaveCount(4);
  const names = await moves.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  expect(new Set(names).size, `names: ${names.join(" | ")}`).toBe(4);
  await expect(page.getByRole("button", { name: "remove stop 1: A place you chose" })).toBeVisible();
  await expect(page.getByRole("button", { name: "remove stop 2: A place you chose" })).toBeVisible();
  await ctx.close();
});

// The plan keeps only coordinates for a stop the person added: the list and the map's callout name it from the trip's own places.
test("an added stop is named by its place in the list and on the map, a dropped pin stays Your stop", async ({ page }) => {
  const [a, charger, b] = DEMO_PLAN.Routes[0].Waypoints;
  const via = (lat: number, lon: number) => ({ ...charger, Name: "", WaypointType: "waypoint", Source: "via", Latitude: lat, Longitude: lon, ChargeDurationSec: 0, MaxPowerKW: 0 });
  const plan = { ...DEMO_PLAN, Routes: [{ ...DEMO_PLAN.Routes[0], Waypoints: [a, via(34.52, -117.3), via(35.1, -116.5), b] }] };
  const inputs = { origin: pt("Los Angeles, CA", a.Latitude, a.Longitude), destination: pt("Las Vegas, NV", b.Latitude, b.Longitude), extra_stops: [pt("Victorville, CA", 34.52, -117.3), pt("A place you chose", 35.1, -116.5)], overnight_flags: [false, false] };
  await stubApi(page);
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-n", name: "Named stops", inputs, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(plan)));
  // The chargers' answer is held: it brings the "no chargers" line to the strip after the map is framed, and the map must not move for it.
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/maps/corridor-layers**", async (r) => { await held; await r.fallback(); });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Named stops/ }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  const list = page.locator("[data-plan-timeline]");
  await expect(list.getByText("Victorville", { exact: true })).toBeVisible();
  await expect(list.getByText("Your stop", { exact: true })).toHaveCount(3); // the badge on both, and the dropped pin's name
  await expect(page.locator("[data-plan-area='map'] [data-map-drawn]")).toHaveAttribute("data-map-drawn", /[1-9]/);
  // A press that spans the answer is still a click: the stop's marker has not moved under it.
  const pin = page.locator(".maplibregl-marker").nth(1);
  const before = (await pin.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + 3);
  await page.mouse.down();
  release();
  await expect(page.getByText(/No chargers in this area/)).toBeVisible();
  await quiet(page);
  expect((await pin.boundingBox())!.y).toBe(before.y);
  await page.mouse.up();
  await expect(page.locator(".rivolt-live")).toContainText("Victorville");
});
