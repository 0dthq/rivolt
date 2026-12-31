import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";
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
// The chargers' answer is held: it brings the "no chargers" line to the strip after the map is framed, and a press across it must still pick the stop.
async function viaPlan(page: Page) {
  const [a, charger, b] = DEMO_PLAN.Routes[0].Waypoints;
  const via = (lat: number, lon: number) => ({ ...charger, Name: "", WaypointType: "waypoint", Source: "via", Latitude: lat, Longitude: lon, ChargeDurationSec: 0, MaxPowerKW: 0 });
  const plan = { ...DEMO_PLAN, Routes: [{ ...DEMO_PLAN.Routes[0], Waypoints: [a, via(34.52, -117.3), via(35.1, -116.5), b] }] };
  const inputs = { origin: pt("Los Angeles, CA", a.Latitude, a.Longitude), destination: pt("Las Vegas, NV", b.Latitude, b.Longitude), extra_stops: [pt("Victorville, CA", 34.52, -117.3), pt("A place you chose", 35.1, -116.5)], overnight_flags: [false, false] };
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-n", name: "Named stops", inputs, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(plan)));
  // An account with a truck: its charge lands in the line the summary keeps for it. Without this answer the line is dropped once the retries end, the
  // bar shrinks by a line and the map moves up, whenever that is.
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: [{ id: "o1", rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S" }] })));
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route("**/api/maps/corridor-layers**", async (r) => { await held; await r.fallback(); });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Named stops/ }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.locator("[data-map-drawn]").first()).toHaveAttribute("data-map-drawn", /[1-9]/);
  const pin = page.locator(".maplibregl-marker").nth(1);
  // Everything else the page asked for is in before anyone presses, so nothing but the held answer can frame the map under the press.
  await quiet(page, { held: /corridor-layers/, stillFor: 1500 });
  const answer = async () => {
    release();
    await expect(page.getByText(/No chargers in this area/)).toBeVisible();
    await quiet(page, { stillFor: 800 });
  };
  return { pin, answer, y: async () => (await pin.boundingBox())!.y };
}

test("an added stop is named by its place in the list and on the map, a dropped pin stays Your stop", async ({ page }) => {
  await stubApi(page);
  const { pin, answer, y } = await viaPlan(page);
  const list = page.locator("[data-plan-timeline]");
  await expect(list.getByText("Victorville", { exact: true })).toBeVisible();
  await expect(list.getByText("Your stop", { exact: true })).toHaveCount(3); // the badge on both, and the dropped pin's name
  const box = (await pin.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 3);
  await page.mouse.down();
  await answer();
  expect(await y()).toBe(box.y);
  await page.mouse.up();
  await expect(page.locator(".rivolt-live")).toContainText("Victorville");
});

test("a reframe that waited for a press beside the stops runs after it", async ({ page }) => {
  await stubApi(page);
  const { answer, y } = await viaPlan(page);
  const before = await y();
  const map = (await page.locator("[data-plan-area='map'] .maplibregl-map").first().boundingBox())!;
  await page.mouse.move(map.x + map.width * 0.92, map.y + map.height * 0.5);
  await page.mouse.down();
  await answer();
  expect(await y()).toBe(before);
  await page.mouse.up();
  await expect.poll(y).not.toBe(before);
});

test("phone: a finger down on a stop when the chargers' answer comes still picks it", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "a finger held down is sent through Chromium's protocol");
  const ctx = await browser.newContext({ viewport: { width: 375, height: 844 }, hasTouch: true, isMobile: true, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page, { designPreview: ["plan_v2"] });
  const { pin, answer, y } = await viaPlan(page);
  const box = (await pin.boundingBox())!;
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: box.x + box.width / 2, y: box.y + 3 }] });
  await answer();
  expect(await y()).toBe(box.y);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect(page.locator(".rivolt-live")).toContainText("Victorville");
  await ctx.close();
});
