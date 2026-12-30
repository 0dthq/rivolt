import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";
import { currentMonth, ledgerMonthFixture, ledgerSummaryFixture } from "../src/lib/ledger";
import { e2eNow } from "./clock";

// Money: a charge's price is confirmed or changed in its row, without opening the charge page.

const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const ago = (days: number) => new Date(e2eNow() - days * 86_400_000).toISOString();
const charge = (n: number, days: number, o: Record<string, unknown>) => ({
  ID: `charge-${n}`, VehicleID: VEHICLE_ID, StartedAt: ago(days), EndedAt: ago(days - 0.02),
  StartSoCPct: 20, EndSoCPct: 80, EnergyAddedKWh: 50, MilesAdded: 150, MaxPowerKW: 180, AvgPowerKW: 110,
  FinalState: "charging_complete", Lat: 40.9, Lon: -100.9, Source: "live", Currency: "USD", network: "", ...o,
});
type Row = ReturnType<typeof charge> & Record<string, unknown>;
const estimate = (net: string, ppk: number) => ({
  Cost: ppk * 50, PricePerKWh: ppk, CostSource: "network_estimate", network: net, network_state: "estimated", network_confidence: 0.9,
});

// A small server: the charges change as the real one changes them, and every write is kept for the assertions.
async function setup(page: Page) {
  await stubApi(page);
  const rows: Row[] = [
    charge(1, 1, estimate("Tesla Supercharger", 0.4)),
    charge(2, 2, { Cost: 0, PricePerKWh: 0, CostSource: "", network_state: "needs_confirmation", network_confidence: 0 }),
    charge(3, 3, estimate("Electrify America", 0.48)),
    charge(4, 4, estimate("Tesla Supercharger", 0.4)),
  ];
  const writes: { method: string; path: string; body: unknown }[] = [];
  const fail = new Set<string>();
  const open = () => rows.filter((r) => r.network_state === "estimated" || r.network_state === "needs_confirmation").length;
  await page.route("**/api/charges?**", (r) => r.fulfill({ json: rows }));
  await page.route(/\/api\/charges\/[^/]+\/pricing\/(un)?confirm$/, async (r) => {
    const url = new URL(r.request().url()).pathname;
    const [, id, action] = url.match(/charges\/([^/]+)\/pricing\/(\w+)$/)!;
    writes.push({ method: r.request().method(), path: url, body: null });
    if (fail.has(id)) return r.fulfill({ status: 500, json: { error: "boom" } });
    // The server confirms only an estimate: a network's rate or a typical public price.
    const found = rows.find((x) => x.ID === id)!;
    if (!["network_estimate", "observed_estimate"].includes(found.CostSource as string)) return r.fulfill({ status: 409, json: { error: "no estimate" } });
    found.network_state = action === "confirm" ? "confirmed" : "estimated";
    return r.fulfill({ json: {} });
  });
  // The charge's own page, where a price is changed.
  await page.route(/\/api\/charges\/[^/]+\/pricing$/, async (r) => {
    const [, id] = new URL(r.request().url()).pathname.match(/charges\/([^/]+)\/pricing$/)!;
    const body = r.request().postDataJSON();
    writes.push({ method: r.request().method(), path: `/api/charges/${id}/pricing`, body });
    Object.assign(rows.find((x) => x.ID === id)!, { PricePerKWh: body.price_per_kwh, Cost: body.cost, CostSource: "user", network_state: null });
    return r.fulfill({ json: {} });
  });
  await page.route(/\/api\/charges\/charge-\d+$/, (r) => r.fulfill({ json: rows.find((x) => r.request().url().endsWith(x.ID)) }));
  await page.route("**/api/settings/charging/networks", (r) =>
    r.fulfill({
      json: [
        { name: "Tesla Supercharger", price_per_kwh: 0.4, currency: "USD", slug: "tesla_sc" },
        { name: "Electrify America", price_per_kwh: 0.48, currency: "USD", slug: "ea" },
      ],
    }),
  );
  await page.route("**/api/ledger/summary**", (r) =>
    r.fulfill({ json: { ...ledgerSummaryFixture(12, new Date(e2eNow())), to_confirm_count: open(), needs_attention_count: 0 } }),
  );
  return { rows, writes, fail };
}

const row = (page: Page, id: string) => page.locator(`[data-testid=to-confirm-list] li:has([data-charge=${id}])`);
const top = async (page: Page, id: string) => (await row(page, id).boundingBox())!.y;

for (const [vpName, vp] of [
  ["iphone", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 900 }],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`confirm in the row · ${vpName} · ${theme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: vp, colorScheme: theme });
      const page = await ctx.newPage();
      await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), theme);
      const { writes } = await setup(page);
      await page.goto("/money?filter=confirm");
      await expect(row(page, "charge-1")).toContainText("Tesla Supercharger · $0.400/kWh");
      await expect(row(page, "charge-1")).toContainText("$20.00");
      // No price found: nothing to confirm, the price is added on the charge.
      await expect(row(page, "charge-2").getByRole("link", { name: "Add price" })).toHaveAttribute("href", /\/charges\/charge-2#pricing$/);
      await expect(row(page, "charge-2").getByRole("button")).toHaveCount(0);
      await expect(page.getByTestId("to-confirm-list").locator("input, select")).toHaveCount(0);
      // The savings card above the list grows when its answer lands: positions are read after that.
      await expect(page.locator("[data-savings]")).toContainText("could have saved");
      await row(page, "charge-1").scrollIntoViewIfNeeded();
      const before = [await top(page, "charge-1"), await top(page, "charge-2")];
      const next = row(page, "charge-3").getByRole("button", { name: "Confirm" });
      const nextAt = await next.boundingBox();

      await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
      await expect(row(page, "charge-1")).toContainText("Confirmed");
      await expect(row(page, "charge-1").getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(page.getByRole("button", { name: /3 charges to confirm/ })).toBeVisible();
      // Nothing slid: this row and the next are where they were.
      expect([await top(page, "charge-1"), await top(page, "charge-2")]).toEqual(before);
      expect(await next.boundingBox()).toEqual(nextAt);
      expect(writes).toEqual([{ method: "POST", path: "/api/charges/charge-1/pricing/confirm", body: null }]);
      await page.screenshot({ path: path.join(SHOTS, `money-confirm-${vpName}-${theme}.png`) });

      await row(page, "charge-1").getByRole("button", { name: "Undo" }).click();
      await expect(row(page, "charge-1").getByRole("button", { name: "Confirm" })).toBeVisible();
      await expect(page.getByRole("button", { name: /4 charges to confirm/ })).toBeVisible();
      expect(writes.at(-1)!.path).toBe("/api/charges/charge-1/pricing/unconfirm");
      await ctx.close();
    });
  }
}

test("a failed confirm says so in the row", async ({ page }) => {
  const { fail } = await setup(page);
  fail.add("charge-1");
  await page.goto("/money?filter=confirm");
  await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
  await expect(row(page, "charge-1").getByRole("alert")).toBeVisible();
  await expect(row(page, "charge-1")).not.toContainText("Confirmed");
});

test("Modify opens the charge; back lands on the same list at the same place, with the new price", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const { writes } = await setup(page);
  // A month that is not the current one.
  const last = currentMonth(new Date(e2eNow() - 40 * 86_400_000));
  await page.goto(`/money?month=${last}`);
  await page.getByRole("button", { name: /4 charges to confirm/ }).click();
  await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
  await expect(row(page, "charge-1")).toContainText("Confirmed");
  const modify = row(page, "charge-4").getByRole("link", { name: "Modify" });
  await modify.scrollIntoViewIfNeeded();
  const at = await page.evaluate(() => window.scrollY);
  expect(at).toBeGreaterThan(0);
  await modify.click();
  await expect(page).toHaveURL(/\/charges\/charge-4#pricing$/);
  // Changed there, with the page's own editor.
  const card = page.locator("#pricing");
  await card.getByRole("spinbutton", { name: "Price per kWh" }).fill("0.3");
  await card.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => writes.at(-1)?.path).toBe("/api/charges/charge-4/pricing");
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/money\\?month=${last}&filter=confirm$`));
  await expect(row(page, "charge-4")).toContainText("Saved");
  await expect(row(page, "charge-4")).toContainText("$15.00");
  // The row confirmed before leaving is still there, so nothing moved.
  await expect(row(page, "charge-1")).toContainText("Confirmed");
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(at);
});

test("a month's receipt is confirmed in its row", async ({ page }) => {
  const { rows, writes } = await setup(page);
  const month = currentMonth(new Date(e2eNow()));
  await page.route("**/api/ledger/monthly**", (r) => {
    const m = ledgerMonthFixture(month, new Date(e2eNow()));
    const rc = m.receipts.find((x) => x.cost_source === "network_estimate")!;
    const open = rows[0].network_state === "estimated";
    rc.network_state = open ? "estimated" : "confirmed";
    rc.sessions = [{ ...rc.sessions[0], charge_id: "charge-1", network_state: rc.network_state }];
    return r.fulfill({ json: m });
  });
  await page.goto("/money");
  const line = page.locator("li", { has: page.locator("[data-charge=charge-1]") });
  await expect(line).toContainText("Tesla Supercharger · $0.400/kWh");
  await expect(line.getByRole("link", { name: "Modify" })).toHaveCount(1);
  await line.getByRole("button", { name: "Confirm" }).click();
  await expect(line).toContainText("Confirmed");
  await expect(line.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(writes).toEqual([{ method: "POST", path: "/api/charges/charge-1/pricing/confirm", body: null }]);
  expect(new URL(page.url()).pathname).toBe("/money");
});

test("a typical-price charge confirms and undoes like the others", async ({ page }) => {
  const { rows } = await setup(page);
  rows[0].CostSource = "observed_estimate";
  await page.goto("/money?filter=confirm");
  await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
  await expect(row(page, "charge-1")).toContainText("Confirmed");
  await row(page, "charge-1").getByRole("button", { name: "Undo" }).click();
  await expect(row(page, "charge-1").getByRole("button", { name: "Confirm" })).toBeVisible();
});

test("a receipt keeps its link to the charge when the charges do not load", async ({ page }) => {
  await setup(page);
  await page.route("**/api/charges?**", (r) => r.fulfill({ status: 500, json: { error: "boom" } }));
  const month = currentMonth(new Date(e2eNow()));
  await page.route("**/api/ledger/monthly**", (r) => {
    const m = ledgerMonthFixture(month, new Date(e2eNow()));
    const rc = m.receipts.find((x) => x.cost_source === "network_estimate")!;
    rc.network_state = "estimated";
    rc.sessions = [{ ...rc.sessions[0], charge_id: "charge-1", network_state: "estimated" }];
    return r.fulfill({ json: m });
  });
  await page.goto("/money");
  await expect(page.getByRole("link", { name: "Confirm", exact: true })).toHaveAttribute("href", /\/charges\/charge-1#pricing$/);
});
