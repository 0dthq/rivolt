import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";
import { currentMonth, ledgerMonthFixture, ledgerMonthFromReceipts, ledgerSummaryFixture, type Receipt } from "../src/lib/ledger";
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
async function setup(page: Page, opts: Parameters<typeof stubApi>[1] = {}) {
  await stubApi(page, opts);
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
  // All or nothing, and one Undo, as the server does them. A row named in `changed` was written again since.
  const changed = new Set<string>();
  let batch: { id: string; state: unknown }[] = [];
  await page.route("**/api/charges/confirm-all", (r) => {
    const body = r.request().postDataJSON() as { charges: { id: string; price_per_kwh: number }[] };
    writes.push({ method: r.request().method(), path: "/api/charges/confirm-all", body });
    if (fail.has("all")) return r.fulfill({ status: 409, json: { refused: [body.charges[0].id] } });
    batch = body.charges.map(({ id }) => ({ id, state: rows.find((x) => x.ID === id)!.network_state }));
    for (const { id } of body.charges) rows.find((x) => x.ID === id)!.network_state = "confirmed";
    return r.fulfill({ json: { batch: "b1", done: batch.length } });
  });
  await page.route("**/api/charges/confirm-all/undo", (r) => {
    writes.push({ method: r.request().method(), path: "/api/charges/confirm-all/undo", body: r.request().postDataJSON() });
    const back = batch.filter((c) => !changed.has(c.id));
    for (const c of back) rows.find((x) => x.ID === c.id)!.network_state = c.state;
    return r.fulfill({ json: { undone: back.length, left: batch.length - back.length } });
  });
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
    // A known network is priced by the server at the person's rate there, and counts as confirmed.
    const change = body.network_slug
      ? { PricePerKWh: 0.48, Cost: 24, CostSource: "user", network: "Electrify America", network_state: "confirmed" }
      : { PricePerKWh: body.price_per_kwh, Cost: body.cost, CostSource: "user", network_state: null };
    Object.assign(rows.find((x) => x.ID === id)!, change);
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
  return { rows, writes, fail, changed };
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
  const y = await top(page, "charge-4");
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
  // Only one is left to confirm, and the line over the list still holds its room.
  await expect.poll(() => top(page, "charge-4")).toBe(y);
});

test("Back after confirm all keeps Undo all and the row where it was", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await setup(page);
  await page.goto("/money?filter=confirm");
  const bar = page.getByTestId("confirm-all");
  await bar.getByRole("button", { name: "Confirm all 3" }).click();
  await expect(bar).toContainText("3 confirmed");
  const modify = row(page, "charge-4").getByRole("link", { name: "Modify" });
  await modify.scrollIntoViewIfNeeded();
  const y = await top(page, "charge-4");
  await modify.click();
  // The charge page is up, so the list is gone: before that React still holds it.
  await expect(page.locator("#pricing")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await page.goBack();
  await expect(bar).toContainText("3 confirmed");
  await expect.poll(() => top(page, "charge-4")).toBe(y);
  await bar.getByRole("button", { name: "Undo all" }).click();
  await expect(row(page, "charge-4").getByRole("button", { name: "Confirm" })).toBeVisible();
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

for (const [vpName, vp] of [
  ["iphone", { width: 393, height: 852 }],
  ["desktop", { width: 1440, height: 900 }],
] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`confirm all, with one Undo · ${vpName} · ${theme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: vp, colorScheme: theme, deviceScaleFactor: vpName === "iphone" ? 3 : 2 });
      const page = await ctx.newPage();
      await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), theme);
      const { writes } = await setup(page);
      await page.goto("/money?filter=confirm");
      const bar = page.getByTestId("confirm-all");
      // The charge without a price is not among them.
      const button = bar.getByRole("button", { name: "Confirm all 3" });
      await expect(button).toBeVisible();
      await expect(page.locator("[data-savings]")).toContainText("could have saved");
      await row(page, "charge-1").scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(SHOTS, `money-confirm-all-${vpName}-${theme}-1.png`) });
      const at = await top(page, "charge-1");

      await button.click();
      await expect(bar).toContainText("3 confirmed");
      for (const id of ["charge-1", "charge-3", "charge-4"]) await expect(row(page, id)).toContainText("Confirmed");
      await expect(row(page, "charge-2").getByRole("link", { name: "Add price" })).toBeVisible();
      expect(await top(page, "charge-1")).toBe(at);
      expect(writes).toEqual([
        {
          method: "POST",
          path: "/api/charges/confirm-all",
          body: { charges: [{ id: "charge-1", price_per_kwh: 0.4 }, { id: "charge-3", price_per_kwh: 0.48 }, { id: "charge-4", price_per_kwh: 0.4 }] },
        },
      ]);
      await page.screenshot({ path: path.join(SHOTS, `money-confirm-all-${vpName}-${theme}-2.png`) });

      await bar.getByRole("button", { name: "Undo all" }).click();
      await expect(button).toBeVisible();
      for (const id of ["charge-1", "charge-3", "charge-4"]) await expect(row(page, id).getByRole("button", { name: "Confirm" })).toBeVisible();
      expect(await top(page, "charge-1")).toBe(at);
      expect(writes.at(-1)).toEqual({ method: "POST", path: "/api/charges/confirm-all/undo", body: { batch: "b1" } });
      await ctx.close();
    });
  }
}

test("undo all leaves a charge changed in between, and says so", async ({ page }) => {
  const { changed } = await setup(page);
  await page.goto("/money?filter=confirm");
  const bar = page.getByTestId("confirm-all");
  await bar.getByRole("button", { name: "Confirm all 3" }).click();
  changed.add("charge-3");
  await bar.getByRole("button", { name: "Undo all" }).click();
  await expect(bar).toContainText("1 charge was changed since and left as it is.");
  await expect(row(page, "charge-3")).toContainText("Confirmed");
  await expect(row(page, "charge-1").getByRole("button", { name: "Confirm" })).toBeVisible();
});

test("a refused confirm all says nothing was confirmed", async ({ page }) => {
  const { fail } = await setup(page);
  fail.add("all");
  await page.goto("/money?filter=confirm");
  const bar = page.getByTestId("confirm-all");
  await bar.getByRole("button", { name: "Confirm all 3" }).click();
  await expect(bar.getByRole("alert")).toContainText("nothing was confirmed");
  await expect(row(page, "charge-1").getByRole("button", { name: "Confirm" })).toBeVisible();
});

// One stop, two sessions a minute apart: one Money row.
async function twoPartStop(page: Page, first: Record<string, unknown>, second: Record<string, unknown>, opts: Parameters<typeof stubApi>[1] = {}) {
  const s = await setup(page, opts);
  s.rows.splice(0, s.rows.length, charge(1, 1, first), charge(2, 0.979, second));
  const base = ledgerMonthFixture(currentMonth(new Date(e2eNow())), new Date(e2eNow())).receipts.find((r) => r.kind === "dcfc")!;
  await page.route("**/api/ledger/monthly**", (r) => {
    const sessions = s.rows.map((c) => ({
      ...base.sessions[0], charge_id: c.ID, started_at: c.StartedAt, ended_at: c.EndedAt, kwh: 50, cost: c.Cost, price_per_kwh: c.PricePerKWh,
      cost_source: c.CostSource, network: (c.network as string) || null, network_state: c.network_state ?? null, flags: [],
    }));
    const receipt = {
      ...base, receipt_id: "rcpt_charge-1", started_at: s.rows[0].StartedAt, ended_at: s.rows[1].EndedAt, session_count: 2, sessions, flags: [],
      cost: s.rows.reduce((a, c) => a + (c.Cost as number), 0), cost_source: s.rows.every((c) => c.CostSource === s.rows[0].CostSource) ? s.rows[0].CostSource : "mixed", rate: null, kwh: 100, network: null,
      network_state: null, needs_rate: false, estimate_month: (s.rows[0].estimate_month as string) ?? null,
    };
    return r.fulfill({ json: ledgerMonthFromReceipts(currentMonth(new Date(e2eNow())), [receipt as unknown as Receipt], { now: new Date(e2eNow()) }) });
  });
  return s;
}
const open = (net: string) => ({ ...estimate(net, 0.4), network_state: "estimated" });
const moneyRow = (page: Page) => page.locator("li", { has: page.locator("[data-testid=price-actions]") }).first();

test("a stop of two sessions: one Confirm settles both, one Undo takes both back", async ({ page }) => {
  const { rows, writes } = await twoPartStop(page, open("Tesla Supercharger"), open("Tesla Supercharger"));
  await page.goto("/money");
  const panel = page.getByTestId("price-actions");
  await panel.first().waitFor();
  await expect(panel).toHaveCount(1);
  // The row says it once: the button, then the green mark, never a grey word beside them.
  await expect(moneyRow(page)).not.toContainText("Estimated, confirm");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toContainText("Confirmed");
  await expect(moneyRow(page).getByText(/Confirmed/)).toHaveCount(1);
  expect(rows.map((r) => r.network_state)).toEqual(["confirmed", "confirmed"]);
  await expect(moneyRow(page)).not.toContainText(/\best\./);
  await panel.getByRole("button", { name: "Undo" }).click();
  await expect(panel.getByRole("button", { name: "Confirm" })).toBeVisible();
  expect(rows.map((r) => r.network_state)).toEqual(["estimated", "estimated"]);
  expect(writes.map((w) => w.path)).toEqual(["/api/charges/confirm-all", "/api/charges/charge-1/pricing/unconfirm", "/api/charges/charge-2/pricing/unconfirm"]);
});

test("a stop with one session left: Modify opens that one", async ({ page }) => {
  await twoPartStop(page, { ...open("Tesla Supercharger"), network_state: "confirmed" }, open("Tesla Supercharger"));
  await page.goto("/money");
  await expect(page.getByTestId("price-actions").getByRole("link", { name: "Modify" })).toHaveAttribute("href", /\/charges\/charge-2#pricing$/);
});

test("a network picked on one session is offered for the other", async ({ page }) => {
  const { writes } = await twoPartStop(page, open("Tesla Supercharger"), open("Tesla Supercharger"));
  await page.goto("/charges/charge-1");
  await page.getByRole("button", { name: "Change" }).click();
  await page.locator("select").first().selectOption("Electrify America");
  await page.getByRole("button", { name: "Use this network" }).click();
  const offer = page.getByTestId("stop-network");
  await expect(offer).toContainText("This stop has another session. Use Electrify America for it too?");
  await offer.getByRole("button", { name: "Use Electrify America" }).click();
  await expect(page.getByTestId("stop-network")).toContainText("Electrify America is used for the whole stop.");
  expect(writes.filter((w) => w.path.endsWith("/pricing")).map((w) => w.path)).toEqual(["/api/charges/charge-1/pricing", "/api/charges/charge-2/pricing"]);
});

test("a second pick asks about the stop again", async ({ page }) => {
  await twoPartStop(page, open("Tesla Supercharger"), open("Tesla Supercharger"), { designPreview: ["named_chargers"] });
  await page.goto("/charges/charge-1");
  await page.getByRole("button", { name: "Change" }).click();
  await page.locator("select").first().selectOption("Electrify America");
  await page.getByRole("button", { name: "Use this network" }).click();
  const offer = page.getByTestId("stop-network");
  await offer.getByRole("button", { name: "Not now" }).click();
  await expect(offer).toHaveCount(0);
  const pick = async (name: string) => {
    await page.getByLabel("Prefill from network").selectOption({ index: name === "Tesla Supercharger" ? 1 : 2 });
    await page.getByRole("button", { name: "Save pricing" }).click();
  };
  await pick("Tesla Supercharger");
  await offer.getByRole("button", { name: "Use Tesla Supercharger" }).click();
  await expect(offer).toContainText("Tesla Supercharger is used for the whole stop.");
  // The other session kept the first network picked for the stop: the next pick does not claim it.
  await pick("Electrify America");
  await expect(offer).toHaveCount(0);
});

test("a typical public price says so beside Confirm, and after it", async ({ page }) => {
  const typical = { ...open("Tesla Supercharger"), CostSource: "observed_estimate", estimate_month: "2026-10" };
  await twoPartStop(page, typical, typical);
  await page.goto("/money");
  const panel = page.getByTestId("price-actions");
  await panel.getByRole("button", { name: "Confirm" }).waitFor();
  await expect(moneyRow(page)).toContainText("Estimate: typical price seen by DCFC Tracker, Oct 2026");
  await panel.getByRole("button", { name: "Confirm" }).click();
  await expect(panel).toContainText("Confirmed");
  await expect(moneyRow(page)).toContainText("Typical price seen by DCFC Tracker, Oct 2026");
  await expect(moneyRow(page).getByText(/Confirmed/)).toHaveCount(1);
});
