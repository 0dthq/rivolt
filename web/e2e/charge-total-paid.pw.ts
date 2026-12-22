import { expect, test } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";
import { e2eNow } from "./clock";

// "Total paid" is a second way to price a charge: it sets rate = total / energy
// and saves through the same price_per_kwh field. Generated data only.
const charge = (o: Record<string, unknown>) => ({
  ID: "charge-tp", VehicleID: VEHICLE_ID,
  StartedAt: new Date(e2eNow() - 2 * 3_600_000).toISOString(),
  EndedAt: new Date(e2eNow() - 2 * 86_400_000 + 3_600_000).toISOString(),
  StartSoCPct: 40, EndSoCPct: 80, EnergyAddedKWh: 50, MilesAdded: 120, MaxPowerKW: 11, AvgPowerKW: 9.6,
  FinalState: "charging_complete", Lat: 40.9, Lon: -100.9, Source: "live", Currency: "USD", Cost: 0, PricePerKWh: 0,
  kind: "ac", place: "away", cost_source_effective: "unknown", ...o,
});

async function open(page: import("@playwright/test").Page, o: Record<string, unknown> = {}) {
  await stubApi(page);
  await page.route("**/api/charges?**", (r) => r.fulfill({ json: [charge(o)] }));
  await page.route("**/api/settings/charging/networks", (r) => r.fulfill({ json: [] }));
  await page.goto("/charges/charge-tp");
}

test("typing a total fills the rate and saves price_per_kwh", async ({ page }) => {
  let body: Record<string, unknown> = {};
  await open(page);
  await page.route("**/api/charges/charge-tp/pricing", (r) => {
    body = r.request().postDataJSON();
    return r.fulfill({ json: charge({ PricePerKWh: 0.4, Cost: 20 }) });
  });
  await page.getByTestId("total-paid").fill("20");
  await expect(page.getByPlaceholder("e.g. 0.43")).toHaveValue("0.40000");
  await expect(page.getByTestId("total-paid-rate")).toContainText("0.400");
  await page.getByRole("button", { name: "Save pricing" }).click();
  await expect.poll(() => body.price_per_kwh).toBe(0.4);
  expect(body.cost).toBeCloseTo(20, 5);
});

test("typing a rate fills the total; clearing the total clears the rate", async ({ page }) => {
  await open(page);
  await page.getByPlaceholder("e.g. 0.43").fill("0.5");
  await expect(page.getByTestId("total-paid")).toHaveValue("25.00");
  await page.getByTestId("total-paid").fill("");
  await expect(page.getByPlaceholder("e.g. 0.43")).toHaveValue("");
});

test("no energy: Total paid is disabled and says why", async ({ page }) => {
  await open(page, { EnergyAddedKWh: 0 });
  await expect(page.getByTestId("total-paid")).toBeDisabled();
  await expect(page.getByTestId("total-paid-off")).toBeVisible();
});

test("a rate saved from a total reopens exactly and re-saves without drift", async ({ page }) => {
  let body: Record<string, unknown> = {};
  await open(page, { EnergyAddedKWh: 72.4, PricePerKWh: 0.43052, Cost: 31.1699 });
  await page.route("**/api/charges/charge-tp/pricing", (r) => {
    body = r.request().postDataJSON();
    return r.fulfill({ json: charge({ PricePerKWh: 0.43052 }) });
  });
  await expect(page.getByPlaceholder("e.g. 0.43")).toHaveValue("0.43052");
  await page.getByRole("button", { name: "Save pricing" }).click();
  await expect.poll(() => body.price_per_kwh).toBe(0.43052);
  expect(body.cost).toBeCloseTo(0.43052 * 72.4, 4);
});
