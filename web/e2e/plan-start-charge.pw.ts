import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const HOME = { latitude: 44.37, longitude: -100.35 };

test("leaving tomorrow from home starts at the truck's charge limit and says so", async ({ page }) => {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/settings/home-location", (r) => r.fulfill(j({ set: true, ...HOME, label: "Home" })));
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: [{ rivian_vehicle_id: "veh-sample", name: "Sample R1S", vin: "SAMPLE0000000001", display_name: "Sample R1S", model: "R1S", pack_kwh: 135 }] })));
  await page.route("**/api/state/*", (r) => r.fulfill(j({ vehicle_id: "veh-sample", at: new Date().toISOString(), battery_level_pct: 52, charge_target_pct: 80, latitude: HOME.latitude, longitude: HOME.longitude })));
  await page.route("**/api/trips/start/*", (r) => r.fulfill(j({ position: { lat: HOME.latitude, lon: HOME.longitude, soc: 52, at: new Date().toISOString() } })));
  await page.route("**/api/charges?*", (r) => r.fulfill(j([1, 2, 3].map(() => ({ PlaceOverride: "", place_auto: "home", EnergyAddedKWh: 40, AvgPowerKW: 10.5, MaxPowerKW: 11 })))));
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

  // Picking "Now" by hand stays through a change of date.
  await now.click();
  await tomorrow.click();
  await expect(now).toHaveAttribute("aria-pressed", "true");
});
