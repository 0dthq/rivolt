import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID, type StubOptions } from "./stub";

// The figures the Now card used to show are on Live now: on the same data they are the same figures, to the digit.
const drive = { elapsedMin: 22, mph: () => 45, soc: (m: number) => 71 - m * 0.18 };
const dc = { elapsedMin: 25, soc: (m: number) => 15 + m, kw: (m: number) => 190 - m * 3, pack: (m: number) => 21 + m * 0.2 };
const ac = { elapsedMin: 90, soc: (m: number) => 40 + m * 0.13, kw: () => 11 };

// The card that keeps its figures (no Live view on), then the Live view, on one stub.
async function both(page: Page, o: StubOptions) {
  const read = async (flags: string[], path: string, ready: string) => {
    const p = await page.context().newPage();
    await stubApi(p, { nowEndpoint: true, ...o, designPreview: flags });
    // The truck's session can be a percent behind its state: both pages still say one battery.
    if (o.chargeCase) {
      const soc = o.chargeCase.soc(o.chargeCase.elapsedMin);
      await p.route(`**/api/live-session/${VEHICLE_ID}`, (r) => r.fulfill({ json: { at: new Date().toISOString(), vehicle_id: VEHICLE_ID, active: true, vehicle_charger_state: "charging_active", power_kw: o.chargeCase!.kw(o.chargeCase!.elapsedMin), soc_pct: soc - 1, time_elapsed_seconds: 1500, time_remaining_seconds: 1500, total_charged_energy_kwh: 43, range_added_km: 185, kilometers_charged_per_hour: 450, start_time: "", current_price: "19.80", current_currency: "USD", is_free_session: false, is_rivian_charger: true } }));
    }
    await p.goto(path);
    await expect(p.locator(ready)).toBeVisible();
    await p.waitForLoadState("networkidle");
    const text = (await p.locator(path === "/" ? "[data-now-v2]" : "main").innerText()).replace(/\s+/g, " ");
    await p.close();
    return text;
  };
  return { now: await read(["now_parked_graph"], "/", "[data-now-v2]"), live: await read(["now_parked_graph", "live_v2"], "/live", "main") };
}
// One pattern, or one per page where the two lay the figure out differently.
const same = (pages: { now: string; live: string }, figures: Record<string, RegExp | [RegExp, RegExp]>) => {
  const pick = (text: string, side: 0 | 1) => Object.fromEntries(Object.entries(figures).map(([k, re]) => [k, (Array.isArray(re) ? re[side] : re).exec(text)?.[1] ?? "not shown"]));
  const now = pick(pages.now, 0);
  expect(Object.values(now), "the old card shows each figure").not.toContain("not shown");
  expect(pick(pages.live, 1)).toEqual(now);
};

test("drive: distance, time, efficiency and energy are the same on both @webkit", async ({ page }) => {
  same(await both(page, { scenario: "driving", driveCase: drive }), {
    distance: /distance ([\d.]+ mi)/i,
    time: /time (\d+ min)/i,
    efficiency: /efficiency ([\d.]+ mi\/kWh)/i,
    energy: /energy used ([\d.]+ kWh)/i,
  });
});

for (const [name, chargeCase] of Object.entries({ dc, ac })) {
  test(`${name} charge: battery, range when done, range added and cost are the same on both @webkit`, async ({ page }) => {
    same(await both(page, { scenario: "charging", chargeCase }), {
      // The ring on the card, the start of the bar on Live.
      battery: [/(\d+) ?% [\d,]+ mi range/i, /(\d+)% .{0,30}→ 80%/],
      whenDone: /([\d,]+ mi) when done/,
      added: /\+([\d.]+ kWh)/,
      rangeAdded: /\+([\d.]+ mi)\b/,
      cost: /(\$\d+\.\d\d)/,
    });
  });
}
