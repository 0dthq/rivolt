import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const HOME = { latitude: 44.37, longitude: -100.35 };

async function truckAtHome(page: Page) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/settings/home-location", (r) => r.fulfill(j({ set: true, ...HOME, label: "Home" })));
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: [{ rivian_vehicle_id: "veh-sample", name: "Sample R1S", vin: "SAMPLE0000000001", display_name: "Sample R1S", model: "R1S", pack_kwh: 135 }] })));
  await page.route("**/api/state/*", (r) => r.fulfill(j({ vehicle_id: "veh-sample", at: new Date().toISOString(), battery_level_pct: 52, charge_target_pct: 80, latitude: HOME.latitude, longitude: HOME.longitude })));
  await page.route("**/api/trips/start/*", (r) => r.fulfill(j({ position: { lat: HOME.latitude, lon: HOME.longitude, soc: 52, at: new Date().toISOString() } })));
  await page.route("**/api/charges?*", (r) => r.fulfill(j([1, 2, 3].map(() => ({ VehicleID: "veh-sample", PlaceOverride: "", place_auto: "home", EnergyAddedKWh: 40, AvgPowerKW: 10.5, MaxPowerKW: 11 })))));
}

test("leaving tomorrow from home starts at the truck's charge limit and says so", async ({ page }) => {
  await truckAtHome(page);
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([{ label: "Cabin", latitude: 44.08, longitude: -103.23 }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(DEMO_PLAN)));
  const saved: { inputs?: { starting_soc?: string } }[] = [];
  await page.route("**/api/trips/saved", (r) => {
    if (r.request().method() !== "POST") return r.fulfill(j([]));
    saved.push(r.request().postDataJSON());
    return r.fulfill(j({ id: "trip-sample", name: "Sample", inputs: {} }));
  });
  await page.goto("/trips/plan");

  const now = page.getByRole("button", { name: "Now 52%" });
  await expect(now).toHaveAttribute("aria-pressed", "true");
  const tomorrow = page.getByRole("button", { name: "Tomorrow 8am" });
  await expect(tomorrow).toHaveAttribute("aria-pressed", "false");
  await tomorrow.click();
  await expect(tomorrow).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Charge limit 80%" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-plan-soc-assumed]")).toHaveText("Assumes you charge to 80% before you leave.");

  const hour = page.getByRole("button", { name: "+1h" });
  await hour.click();
  await expect(hour).toHaveAttribute("aria-pressed", "true");
  await expect(tomorrow).toHaveAttribute("aria-pressed", "false");

  // The line over the result and the saved trip have the charge the plan was made with.
  await tomorrow.click();
  await page.locator('[data-plan-field][data-heading="To"] [data-plan-chip]').filter({ hasText: "Cabin" }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.getByText(/80% charge(?! now)/).first()).toBeVisible();
  await page.getByRole("button", { name: "Save trip" }).first().click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0].inputs?.starting_soc).toBe("80");

  await page.goto("/trips/plan");
  await expect(now).toHaveAttribute("aria-pressed", "true");

  // "Now" picked by hand stays through a change of date.
  await tomorrow.click();
  await now.click();
  await page.getByRole("button", { name: "+1h" }).click();
  await expect(now).toHaveAttribute("aria-pressed", "true");
});

test("an opened trip names its plan's own charge, and a new plan of it is saved with the new one", async ({ page }) => {
  await truckAtHome(page);
  const plan = { ...DEMO_PLAN, Routes: [{ ...DEMO_PLAN.Routes[0], Waypoints: DEMO_PLAN.Routes[0].Waypoints.map((w, i) => (i === 0 ? { ...w, DepartureSoC: 90 } : w)) }] };
  const updates: { inputs?: { starting_soc?: string } }[] = [];
  const trip = { id: "st-s", name: "West", inputs: { origin: { lat: HOME.latitude, lon: HOME.longitude, label: "Home" }, destination: { lat: 44.08, lon: -103.23, label: "Cabin" }, extra_stops: [], overnight_flags: [] }, plan, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" };
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([trip])));
  await page.route("**/api/trips/saved/st-s", (r) => {
    updates.push(r.request().postDataJSON());
    return r.fulfill(j(trip));
  });
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(DEMO_PLAN)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /West/ }).click();
  await expect(page.getByText(/90% charge(?! now)/).first()).toBeVisible();

  await page.getByRole("button", { name: /Edit$/ }).first().click();
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await page.getByRole("button", { name: "Update plan" }).click();
  await expect(page.getByText(/80% charge(?! now)/).first()).toBeVisible();
  await page.getByRole("button", { name: "Update saved trip" }).click();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect.poll(() => updates.length).toBe(1);
  expect(updates[0].inputs?.starting_soc).toBe("80");
});

test("Plan pressed before the home charges are in waits for them", async ({ page }) => {
  await truckAtHome(page);
  await page.route("**/api/charges?*", async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.fulfill(j([1, 2, 3].map(() => ({ VehicleID: "veh-sample", PlaceOverride: "", place_auto: "home", EnergyAddedKWh: 40, AvgPowerKW: 10.5, MaxPowerKW: 11 }))));
  });
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([{ label: "Cabin", latitude: 44.08, longitude: -103.23 }])));
  const asked: { starting_soc?: number }[] = [];
  await page.route("**/api/trips/plan", (r) => {
    asked.push(r.request().postDataJSON());
    return r.fulfill(j(DEMO_PLAN));
  });
  await page.goto("/trips/plan");
  await expect(page.getByRole("button", { name: "Now 52%" })).toBeVisible();
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await page.locator('[data-plan-field][data-heading="To"] [data-plan-chip]').filter({ hasText: "Cabin" }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0].starting_soc).toBe(80);
  await expect(page.getByText(/80% charge(?! now)/).first()).toBeVisible();
});

for (const [what, pick, soc] of [["a charge picked by hand does not wait for them", "100%", 100], ["without them the plan goes ahead at the charge now", null, 52]] as const) {
  test(`the home charges never answer: ${what}`, async ({ page }) => {
    await truckAtHome(page);
    await page.route("**/api/charges?*", () => new Promise(() => {}));
    await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([{ label: "Cabin", latitude: 44.08, longitude: -103.23 }])));
    const asked: { starting_soc?: number }[] = [];
    await page.route("**/api/trips/plan", (r) => {
      asked.push(r.request().postDataJSON());
      return r.fulfill(j(DEMO_PLAN));
    });
    await page.goto("/trips/plan");
    await expect(page.getByRole("button", { name: "Now 52%" })).toBeVisible();
    await page.getByRole("button", { name: "Tomorrow 8am" }).click();
    if (pick) await page.getByRole("button", { name: pick, exact: true }).click();
    await page.locator('[data-plan-field][data-heading="To"] [data-plan-chip]').filter({ hasText: "Cabin" }).click();
    await page.getByRole("button", { name: "Plan trip" }).click();
    // Picked by hand, the plan is asked for at once; otherwise after the planner's own wait of 4 seconds.
    await expect.poll(() => asked.length, { timeout: pick ? 2000 : 8000 }).toBe(1);
    expect(asked[0].starting_soc).toBe(soc);
  });
}
