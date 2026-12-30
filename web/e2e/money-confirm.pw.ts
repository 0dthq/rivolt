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
  await page.route(/\/api\/charges\/[^/]+\/pricing(\/(un)?confirm)?$/, async (r) => {
    const url = new URL(r.request().url()).pathname;
    const [, id, action] = url.match(/charges\/([^/]+)\/pricing\/?(\w*)$/)!;
    const body = r.request().postData() ? r.request().postDataJSON() : null;
    writes.push({ method: r.request().method(), path: url, body });
    if (fail.has(id)) return r.fulfill({ status: 500, json: { error: "boom" } });
    const row = rows.find((x) => x.ID === id)!;
    if (action === "confirm") row.network_state = "confirmed";
    else if (action === "unconfirm") row.network_state = "estimated";
    else if (body.use_home_rate) Object.assign(row, { PricePerKWh: 0.15, Cost: 7.5, CostSource: "home_rate" });
    else Object.assign(row, { PricePerKWh: body.price_per_kwh ?? 0.5, Cost: body.cost ?? 25, CostSource: "user", network_state: null });
    return r.fulfill({ json: {} });
  });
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
      // No price found: the fields are there, with nothing to confirm.
      await expect(row(page, "charge-2").getByTestId("price-editor")).toBeVisible();
      await expect(row(page, "charge-2").getByRole("button", { name: "Confirm" })).toHaveCount(0);
      await row(page, "charge-3").getByRole("button", { name: "Change" }).click();
      await expect(row(page, "charge-3").getByTestId("price-editor")).toBeVisible();
      // The known network is chosen, and Save is the only way forward while the row is being changed.
      await expect(row(page, "charge-3").getByRole("combobox")).toHaveValue("Electrify America");
      await expect(row(page, "charge-3").getByRole("button", { name: /^(Confirm|Change)$/ })).toHaveCount(0);
      await row(page, "charge-1").scrollIntoViewIfNeeded();
      const before = [await top(page, "charge-1"), await top(page, "charge-2")];

      await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
      await expect(row(page, "charge-1")).toContainText("Confirmed");
      await expect(row(page, "charge-1").getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(page.getByRole("button", { name: /3 charges to confirm/ })).toBeVisible();
      // Nothing slid: this row and the next are where they were.
      expect([await top(page, "charge-1"), await top(page, "charge-2")]).toEqual(before);
      expect(page.url()).toContain("/money");
      expect(writes).toEqual([{ method: "POST", path: "/api/charges/charge-1/pricing/confirm", body: null }]);
      await page.screenshot({ path: path.join(SHOTS, `money-confirm-${vpName}-${theme}.png`), fullPage: false });
      await page.getByTestId("to-confirm-list").screenshot({ path: path.join(SHOTS, `money-confirm-list-${vpName}-${theme}.png`) });

      await row(page, "charge-1").getByRole("button", { name: "Undo" }).click();
      await expect(row(page, "charge-1").getByRole("button", { name: "Confirm" })).toBeVisible();
      await expect(page.getByRole("button", { name: /4 charges to confirm/ })).toBeVisible();
      expect(writes.at(-1)!.path).toBe("/api/charges/charge-1/pricing/unconfirm");
      await ctx.close();
    });
  }
}

test("confirm all: one network and rate, with the sum; undo all", async ({ page }) => {
  const { writes } = await setup(page);
  await page.goto("/money?filter=confirm");
  const bar = page.getByTestId("confirm-group");
  // Only Tesla has two at one rate; the single Electrify America charge gets no group.
  await expect(bar).toHaveCount(1);
  await expect(bar).toContainText("Tesla Supercharger · $0.400/kWh");
  const at = await top(page, "charge-1");
  await bar.getByRole("button", { name: "Confirm all 2 · $40.00" }).click();
  await expect(bar.getByRole("button", { name: "Undo all 2" })).toBeVisible();
  await expect(row(page, "charge-4")).toContainText("Confirmed");
  expect(await top(page, "charge-1")).toBe(at);
  expect(writes.map((w) => w.path)).toEqual(["/api/charges/charge-1/pricing/confirm", "/api/charges/charge-4/pricing/confirm"]);
  await bar.getByRole("button", { name: "Undo all 2" }).click();
  await expect(bar.getByRole("button", { name: "Confirm all 2 · $40.00" })).toBeVisible();
});

test("a typed price is saved in the row, and a failed write says so", async ({ page }) => {
  const { writes, fail } = await setup(page);
  fail.add("charge-1");
  await page.goto("/money?filter=confirm");
  await row(page, "charge-1").getByRole("button", { name: "Confirm" }).click();
  await expect(row(page, "charge-1").getByRole("alert")).toBeVisible();
  await expect(row(page, "charge-1")).not.toContainText("Confirmed");

  const two = row(page, "charge-2");
  await two.getByRole("spinbutton", { name: "Total paid" }).fill("21");
  await two.getByRole("button", { name: "Save" }).click();
  await expect(two).toContainText("Saved");
  await expect(two).toContainText("$21.00");
  // What the charge page's form sends for the same typing.
  expect(writes.at(-1)).toEqual({ method: "PATCH", path: "/api/charges/charge-2/pricing", body: { cost: 21, currency: "USD", price_per_kwh: 0.42 } });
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
  await line.getByRole("button", { name: "Confirm" }).click();
  await expect(line).toContainText("Confirmed");
  await expect(line.getByRole("button", { name: "Undo" })).toBeVisible();
  expect(writes).toEqual([{ method: "POST", path: "/api/charges/charge-1/pricing/confirm", body: null }]);
  expect(new URL(page.url()).pathname).toBe("/money");
});

// The month's rows: one home charge without a price, one finished charge with one.
async function month(page: Page, homeRate: number) {
  const s = await setup(page);
  s.rows.push(charge(5, 5, { Cost: 0, PricePerKWh: 0, CostSource: "", Lat: 40.1, Lon: -100.1 }), charge(6, 6, { Cost: 7.5, PricePerKWh: 0.15, CostSource: "home_rate" }));
  const settingsWrites: unknown[] = [];
  let rate = homeRate;
  await page.route("**/api/settings/charging/", (r) => {
    if (r.request().method() === "PATCH") {
      const body = r.request().postDataJSON();
      settingsWrites.push(body);
      rate = body.home_price_per_kwh;
    }
    return r.fulfill({ json: { home_price_per_kwh: rate, home_currency: "USD", home_price_source: rate > 0 ? "user" : "" } });
  });
  const now = new Date(e2eNow());
  await page.route("**/api/ledger/monthly**", (r) => {
    const m = ledgerMonthFixture(currentMonth(now), now);
    const [a, b] = m.receipts;
    const at = (n: number, rc: (typeof m.receipts)[number]) => {
      const row = s.rows[n - 1];
      const priced = row.CostSource !== "";
      return {
        ...rc,
        receipt_id: `rcpt_charge-${n}`,
        started_at: row.StartedAt,
        place: "home",
        kind: "ac" as const,
        peak_kw: 7.4,
        kwh: 50,
        cost: priced ? (row.Cost as number) : null,
        cost_source: (priced ? row.CostSource : "unknown") as typeof rc.cost_source,
        flags: [],
        network: undefined,
        network_state: undefined,
        needs_rate: false,
        session_count: 1,
        sessions: [{ ...rc.sessions[0], charge_id: `charge-${n}`, cost: priced ? (row.Cost as number) : null, cost_source: (priced ? row.CostSource : "unknown") as typeof rc.cost_source, flags: [], network_state: undefined, needs_rate: false, kind: "ac" as const, kwh: 50, started_at: row.StartedAt }],
      };
    };
    return r.fulfill({ json: { ...m, receipts: [at(5, a), at(6, b)] } });
  });
  await page.goto("/money");
  const line = (n: number) => page.locator("li", { has: page.locator(`a[href$="charge-${n}"]`) });
  return { ...s, settingsWrites, line };
}

test("a home charge without a price: the home rate is entered once, there", async ({ browser }) => {
  for (const theme of ["dark", "light"] as const) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme });
    const page = await ctx.newPage();
    await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), theme);
    const { writes, settingsWrites, line } = await month(page, 0);
    await line(5).getByRole("button", { name: "Add price" }).click();
    await expect(line(5).getByRole("checkbox", { name: "Save as my home rate for new charges" })).toBeChecked();
    await line(5).getByRole("spinbutton", { name: "Price per kWh" }).fill("0.15");
    await line(5).scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, `money-home-unpriced-${theme}.png`) });
    await line(5).getByRole("button", { name: "Save" }).click();
    await expect(line(5)).toContainText("Saved");
    expect(settingsWrites).toEqual([{ home_price_per_kwh: 0.15 }]);
    expect(writes).toEqual([{ method: "PATCH", path: "/api/charges/charge-5/pricing", body: { cost: 7.5, currency: "USD", price_per_kwh: 0.15 } }]);
    await ctx.close();
  }
});

test("a home rate already set is one tap, and so is Free", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes, settingsWrites, line } = await month(page, 0.15);
  await line(5).getByRole("button", { name: "Add price" }).click();
  await expect(line(5).getByRole("checkbox")).toHaveCount(0);
  await line(5).getByRole("button", { name: "Use my home rate · $0.150" }).click();
  await expect(line(5)).toContainText("Saved");
  expect(writes.at(-1)!.body).toEqual({ use_home_rate: true });

  // A finished charge: nothing asks, the amount is tapped.
  await line(6).getByRole("button", { name: "Edit price" }).click();
  await expect(line(6).getByTestId("price-editor")).toBeVisible();
  // Already at the home rate: not offered again.
  await expect(line(6).getByRole("button", { name: /home rate/ })).toHaveCount(0);
  await line(6).scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "money-edit-finished-dark.png") });
  await line(6).getByRole("button", { name: "Free" }).click();
  await expect(line(6).getByTestId("price-editor")).toHaveCount(0);
  expect(writes.at(-1)).toEqual({ method: "PATCH", path: "/api/charges/charge-6/pricing", body: { free: true, currency: "USD" } });
  expect(settingsWrites).toEqual([]);
  expect(new URL(page.url()).pathname).toBe("/money");
});
