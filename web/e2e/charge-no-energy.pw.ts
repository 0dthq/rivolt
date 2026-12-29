import { test, expect, type Page } from "@playwright/test";
import { stubApi } from "./stub";
import { ledgerMonthFixture, ledgerMonthFromReceipts, ledgerSummaryFixture } from "../src/lib/ledger";
import { e2eNow } from "./clock";
import { currentMonth } from "../src/lib/ledger";

const SHOTS = process.env.SHOTS_DIR;
const now = () => new Date(e2eNow());
const at = (minAgo: number) => new Date(e2eNow() - minAgo * 60_000).toISOString();

function charge(id: string, minAgo: number, o: object = {}) {
  return {
    ID: id, VehicleID: "veh-sample-1", StartedAt: at(minAgo), EndedAt: at(minAgo - 4), StartSoCPct: 41, EndSoCPct: 41, EnergyAddedKWh: 0, MilesAdded: 0,
    MaxPowerKW: 0, AvgPowerKW: 0, FinalState: "charging_station_err", Lat: 41.2, Lon: -100.5, Source: "live", Cost: 0, Currency: "USD", PricePerKWh: 0,
    CostSource: "", cost_source_effective: "unknown", place: "away", no_energy: true, no_price: true, ...o,
  };
}
const CHARGES = [
  charge("try-1", 60),
  charge("try-2", 90, { EnergyAddedKWh: 0.02, MaxPowerKW: 3 }),
  charge("good", 200, { no_energy: false, no_price: false, EndSoCPct: 68, EnergyAddedKWh: 36.4, MaxPowerKW: 7, FinalState: "charging_complete", Cost: 5.1, PricePerKWh: 0.14, cost_source_effective: "home_rate", place: "home" }),
];

async function setup(page: Page) {
  await stubApi(page);
  await page.route("**/api/charges", (r) => r.fulfill({ json: CHARGES }));
  await page.route("**/api/charges?**", (r) => r.fulfill({ json: CHARGES }));
  await page.route("**/api/charges/try-1", (r) => r.fulfill({ json: CHARGES[0] }));
  const month = currentMonth(now());
  const base = ledgerMonthFixture(month, now()).receipts;
  const first = base[0];
  const failed = {
    ...first, receipt_id: "rcpt_try-1", kind: "ac" as const, place: "away" as const, kwh: 0, peak_kw: null, soc_start: 41, soc_end: 41, cost: null, rate: null,
    cost_source: "unknown" as const, network: null, needs_rate: false, flags: [], session_count: 1, no_energy: true, no_price: true,
    sessions: [{ ...first.sessions[0], charge_id: "try-1", soc_start: 41, soc_end: 41, kwh: null, cost: null, cost_source: "unknown" as const, flags: [], no_energy: true, no_price: true }],
  };
  const m = ledgerMonthFromReceipts(month, [failed, ...base], { now: now() });
  await page.route("**/api/ledger/monthly**", (r) => r.fulfill({ json: m }));
  await page.route("**/api/ledger/summary**", (r) => r.fulfill({ json: ledgerSummaryFixture(12, now()) }));
}

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const) {
    test(`a charge that added nothing has one label and no price · ${name} · ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await setup(page);
      const shot = async (what: string) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${what}-${name}-${scheme}.png` }); };

      await page.goto("/activity");
      await expect(page.getByText("No energy added")).toHaveCount(2);
      await expect(page.getByText("Unpriced")).toHaveCount(0);
      await expect(page.getByText("no energy recorded")).toHaveCount(0);
      await shot("activity");

      await page.goto("/money");
      const row = page.locator("li", { has: page.locator('a[href$="/charges/try-1"]') }).first();
      await expect(row).toContainText("No energy added");
      await expect(row).not.toContainText(/price|no energy recorded|kWh/i);
      await row.scrollIntoViewIfNeeded();
      await shot("money");

      await page.goto("/charges/try-1");
      await expect(page.getByText("No energy added").first()).toBeVisible();
      await expect(page.getByText("price unknown")).toHaveCount(0);
      await expect(page.locator("#pricing")).toHaveCount(0);
      await shot("detail");
      await ctx.close();
    });
  }
}
