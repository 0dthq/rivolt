import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";
import { quiet } from "./settle";

// The whole-trip page (design key whole_trip). Everything here is made up: a round trip over open country with a saved plan for the way there,
// none for the way back, one stop where several plug-ins failed, and one charge without a price. SHOTS_DIR makes the owner's stills.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const [HOME, MID, FAR] = [[41, -101], [42.5, -101.8], [44, -101.2]];

function enc(pts: number[][]): string {
  let out = "", la = 0, lo = 0;
  const put = (v: number) => { let d = v < 0 ? ~(v << 1) : v << 1; while (d >= 0x20) { out += String.fromCharCode((0x20 | (d & 0x1f)) + 63); d >>= 5; } out += String.fromCharCode(d + 63); };
  for (const [a, b] of pts) { const x = Math.round(a * 1e5), y = Math.round(b * 1e5); put(x - la); put(y - lo); la = x; lo = y; }
  return out;
}
const wavy = (a: number[], b: number[], bend: number) => Array.from({ length: 40 }, (_, i) => { const t = i / 39; return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + bend * Math.sin(Math.PI * t) + 0.04 * Math.sin(i)]; });
const drive = (id: string, start: string, min: number, mi: number, a: number[], b: number[], bend: number) => ({
  ID: id, VehicleID: VEHICLE_ID, StartedAt: start, EndedAt: new Date(Date.parse(start) + min * 60_000).toISOString(), StartSoCPct: 80, EndSoCPct: 40,
  StartOdometerMi: 0, EndOdometerMi: mi, DistanceMi: mi, StartLat: a[0], StartLon: a[1], EndLat: b[0], EndLon: b[1], MaxSpeedMph: 75, AvgSpeedMph: 62,
  EnergyUsedKWh: mi / 2.4, Source: "live", RoutePolyline: enc(wavy(a, b, bend)),
});
const charge = (id: string, start: string, min: number, kwh: number, at: number[], from: number, to: number, kind: "dcfc" | "ac", state = "charging_complete") => ({
  ID: id, VehicleID: VEHICLE_ID, StartedAt: start, EndedAt: new Date(Date.parse(start) + min * 60_000).toISOString(), StartSoCPct: from, EndSoCPct: to,
  EnergyAddedKWh: kwh, MilesAdded: 0, MaxPowerKW: kind === "dcfc" ? 180 : 9, AvgPowerKW: 0, FinalState: state, Lat: at[0], Lon: at[1], Source: "live", Cost: 0, Currency: "USD", PricePerKWh: 0, kind, place: "away",
});
const DRIVES = [
  drive("d1", "2026-10-03T14:00:00Z", 125, 128, HOME, MID, -0.3), drive("d2", "2026-10-03T17:10:00Z", 120, 121, MID, FAR, -0.2),
  drive("d3", "2026-10-04T18:00:00Z", 20, 9, FAR, [44.1, -101], 0.02),
  drive("d4", "2026-10-06T15:00:00Z", 130, 130, FAR, MID, 0.5), drive("d5", "2026-10-06T18:00:00Z", 125, 128, MID, HOME, 0.4),
];
const CHARGES = [
  charge("f1", "2026-10-03T16:08:00Z", 1, 0, MID, 31, 31, "dcfc", "charging_station_error"), charge("f2", "2026-10-03T16:12:00Z", 1, 0.02, MID, 31, 31, "dcfc", "charging_station_error"),
  charge("ok1", "2026-10-03T16:20:00Z", 42, 66, MID, 31, 80, "dcfc"), charge("hotel", "2026-10-04T19:00:00Z", 540, 58, FAR, 38, 82, "ac"),
  charge("ok2", "2026-10-06T17:15:00Z", 38, 60, MID, 32, 78, "dcfc"),
];
const day = (date: string, o: object) => ({ date, drive_ids: [], charge_ids: [], miles: 0, kwh_used: 0, kwh_added: 0, efficiency_mi_per_kwh: null, charging_min: 0, fast_min: 0, cost: 0, estimated_cost: 0, unpriced_sessions: 0, start_soc: null, end_soc: null, plan_status: "none", plans: [], ...o });
const metric = (m: string, planned: number | null, actual: number | null, o: object = {}) => ({ metric: m, unit: "", planned, actual, delta: planned != null && actual != null ? actual - planned : null, reasons: [], ...o });
const TRIP = {
  version: 1, tz: "UTC", currency: "USD", in_progress: false, charging_min: 620, fast_min: 80,
  trip: { trip_id: "trip_d1", vehicle_id: VEHICLE_ID, started_at: "2026-10-03T14:00:00Z", ended_at: "2026-10-06T20:05:00Z", miles: 516, drive_ids: DRIVES.map((d) => d.ID), charge_ids: CHARGES.map((c) => c.ID), fast_sessions: 2, kwh_used: 215, kwh_added: 184, cost: 55.44, estimated_share: 0.48, unpriced_sessions: 1, efficiency_mi_per_kwh: 2.4 },
  directions: { d1: "out", d2: "out", d3: "local", d4: "back", d5: "back" },
  days: [
    day("2026-10-03", { drive_ids: ["d1", "d2"], charge_ids: ["f1", "f2", "ok1"], miles: 249, kwh_used: 104, efficiency_mi_per_kwh: 2.39, charging_min: 42, fast_min: 42, cost: 29.04, start_soc: 71, end_soc: 38, plan_status: "compared", plans: [{ saved_trip_id: "s1", name: "North for the weekend", status: "linked", comparison: {
      currency: "USD", plan_from: "snapshot", status: "complete", leg: { started_at: "2026-10-03T14:00:00Z", arrived_at: "2026-10-03T19:10:00Z", miles: 249 },
      metrics: [metric("cost", 24, 29.04, { actual_complete: true }), metric("energy_kwh", 98, 104), metric("dcfc_stops", 1, 2, { reasons: [{ code: "extra_stop", detail: "You made an extra fast-charge stop." }] }), metric("arrival_soc", 46, 38, { reasons: [{ code: "start_soc_differed", detail: "You left with 71%, not the planned 85%." }] }), metric("duration", 280, 310)],
      stops: [{ match: "same_station", planned: { name: "Example Charging, Midway" }, actual: { kind: "dcfc" } }] } }] }),
    day("2026-10-04", { drive_ids: ["d3"], charge_ids: ["hotel"], miles: 9, kwh_used: 4, efficiency_mi_per_kwh: 2.3, charging_min: 540, unpriced_sessions: 1, start_soc: 38, end_soc: 82 }),
    day("2026-10-05", {}),
    day("2026-10-06", { drive_ids: ["d4", "d5"], charge_ids: ["ok2"], miles: 258, kwh_used: 107, efficiency_mi_per_kwh: 2.41, charging_min: 38, fast_min: 38, cost: 26.4, estimated_cost: 26.4, start_soc: 80, end_soc: 34 }),
  ],
  insights: [
    { code: "left_low", date: "2026-10-03", detail: "Left with 71%; the plan had 85%." }, { code: "parked_loss", detail: "Lost 4% of charge while parked, over 31 hours." },
    { code: "unpriced", detail: "1 charge has no price, so the cost is incomplete.", charge_ids: ["hotel"] },
  ],
  trouble: [{ started_at: "2026-10-03T16:08:00Z", date: "2026-10-03", network: "Example Charging", charge_ids: ["f1", "f2"], failed_at_least: 2, cut_off: 0, reasons: [{ state: "charging_station_error", text: "The charger reported an error", count: 2 }], worked: { charge_id: "ok1", started_at: "2026-10-03T16:20:00Z", kwh: 66, minutes: 42 } }],
};

async function setup(page: Page, on = true, trip: object = TRIP, charges: object[] = CHARGES, demo = false) {
  await page.addInitScript(() => localStorage.setItem("rivolt.period", JSON.stringify({ kind: "custom", offset: 0, from: "2026-10-01", to: "2026-10-31" }))); // the made-up trip's month
  await stubApi(page, demo ? { demoOnly: true, signedIn: false, designPreview: ["whole_trip", "own_trips"] } : { designPreview: on ? ["whole_trip"] : [] });
  const calls: string[] = [];
  await page.route(/\/api\/drives\?/, (r) => r.fulfill(j(DRIVES)));
  await page.route(/\/api\/charges\?/, (r) => r.fulfill(j(charges)));
  await page.route(/\/api\/ledger\/trips/, (r) => {
    const p = new URL(r.request().url()).pathname;
    calls.push(p);
    return r.fulfill(p === "/api/ledger/trips" ? j({ version: 1, tz: "UTC", currency: "USD", trips: [TRIP.trip] }) : p === "/api/ledger/trips/trip_d1" ? j(trip) : j({ error: "not found" }, 404));
  });
  return calls;
}

test("Activity lists the trip, and it opens the whole trip", async ({ page }) => {
  await setup(page);
  await page.goto("/activity");
  const row = page.locator("[data-road-trip]");
  await expect(row).toContainText("516 mi");
  await expect(row).toContainText("1 with no price");
  await row.click();
  await expect(page).toHaveURL(/\/activity\/trips\/trip_d1$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Oct 3 to Oct 6");
  await expect(page.getByTestId("trip-totals")).toContainText("516 mi");
  await expect(page.getByTestId("trip-totals")).toContainText("Includes $26.40 estimated. 1 charge has no price");
});

test("plans sit beside the days they cover, trouble is one block per stop, and the unpriced charge has a link", async ({ page }) => {
  await setup(page);
  await page.goto("/activity/trips/trip_d1");
  const out = page.locator('[data-trip-day="2026-10-03"]'), back = page.locator('[data-trip-day="2026-10-06"]');
  await expect(out.locator('[data-trip-plan="linked"]')).toContainText("North for the weekend");
  await expect(out.locator("[data-pva-bars]")).toBeVisible();
  await expect(out).not.toContainText("extra fast-charge stop"); // the page's own lines count stops by place
  await expect(back).toContainText("No plan was saved for this day.");
  await expect(page.locator('[data-trip-day="2026-10-05"]')).toContainText("No drives or charges started on this day.");
  await expect(page.locator('[data-insight="left_low"]')).toContainText("Left with 71%; the plan had 85%.");
  await expect(page.locator('[data-insight="unpriced"]').getByRole("link")).toHaveAttribute("href", "/charges/hotel");
  await expect(page.getByTestId("trip-trouble")).toContainText("At least 2 plug-ins failed");
  await expect(page.getByTestId("trip-trouble")).toContainText("The charger reported an error (2 times)");
  await expect(out.getByRole("link", { name: /Fast charge/ })).toHaveCount(1); // the failed ones are not rows of their own
  await expect(out).toContainText("Failed plug-ins on this day are under Charging trouble.");
  await expect(out).not.toContainText(/\b0 kWh/);
  await expect(page.getByTestId("whole-trip")).not.toContainText("~");
});

test("a lost meter count, an energy estimate and another currency are said, not shown as zeros", async ({ page }) => {
  const charges = CHARGES.map((c) => (c.ID === "hotel" ? { ...c, EnergyAddedKWh: 0 } : c.ID === "ok1" ? { ...c, EnergyEstimated: true } : c));
  // The server counts a charge with no energy as neither priced nor unpriced.
  const days = TRIP.days.map((d) => (d.date === "2026-10-06" ? { ...d, cost: 0, estimated_cost: 0 } : { ...d, unpriced_sessions: 0 }));
  const insights = [{ code: "other_currency", detail: "1 charge is in another currency and isn't in the cost.", charge_ids: ["ok2"] }];
  await setup(page, true, { ...TRIP, days, insights }, charges);
  await page.goto("/activity/trips/trip_d1");
  await expect(page.locator('[data-trip-day="2026-10-04"]').getByRole("link", { name: /Away charge/ })).toContainText("No energy recorded");
  await expect(page.locator('[data-trip-day="2026-10-04"]')).toContainText("1 charge has no energy recorded, so no price");
  await expect(page.locator('[data-trip-day="2026-10-03"] [data-energy-estimated]')).toHaveAttribute("title", /Estimated from the battery/);
  await expect(page.locator('[data-trip-day="2026-10-06"]')).toContainText("1 charge is in another currency");
  await expect(page.getByTestId("whole-trip")).not.toContainText("$0.00");
});

test("the drive list fails: the figures stay, and no map box waits forever", async ({ page }) => {
  await setup(page);
  await page.route(/\/api\/drives\?/, (r) => r.fulfill(j({ error: "x" }, 500)));
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByText(/Some drives or charges couldn't be loaded/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("trip-totals")).toContainText("516 mi");
  await expect(page.locator(".animate-pulse")).toHaveCount(0);
});

test("without Pro the plans are explained once", async ({ page }) => {
  await setup(page, true, { ...TRIP, days: TRIP.days.map((d) => ({ ...d, plan_status: "pro", plans: [] })) });
  await page.goto("/activity/trips/trip_d1");
  await expect(page.locator('[data-pro-limit="pro_required"]')).toHaveCount(1);
});

test("Share makes a card with the planned and actual figures, no place and no cost until asked", async ({ page }) => {
  await setup(page);
  await page.goto("/activity/trips/trip_d1");
  await page.getByTestId("trip-card-open").click();
  const card = page.getByTestId("trip-receipt-canvas");
  await expect(card).toHaveAttribute("aria-label", /Arrival charge\. 38%\. Planned\. 46%/);
  await expect(card).not.toHaveAttribute("aria-label", /North for the weekend|Example Charging|\$/);
  await page.getByTestId("trip-card-cost").check();
  await expect(card).toHaveAttribute("aria-label", /\$55\.44/);
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save image" }).click()]);
  expect(file.suggestedFilename()).toBe("rivolt-trip.png");
  if (SHOTS) await file.saveAs(path.join(SHOTS, "card.png"));
});

const EXTRAS = { version: 1, start: "Pine Hollow area", end: "Lake Foo area", stops: [{ charge_id: "ok1", name: "Example Charging Midway" }, { charge_id: "hotel", name: "Lake Foo area" }, { charge_id: "ok2", name: "Example Charging Midway" }],
  segments: DRIVES.filter((d) => d.ID !== "d3").map((d) => { const a = [d.StartLat, d.StartLon], b = [d.EndLat, d.EndLon]; return enc(wavy(a, b, d.ID === "d1" ? -0.3 : d.ID === "d2" ? -0.2 : 0.4).map(([x, y]) => [x * 10, y * 10])); }) };

test("the user picks what the card shows: Private, Full details or a mix, kept on this device", async ({ page }) => {
  await setup(page, true, { ...TRIP, trip: { ...TRIP.trip, name: "North loop" } });
  let asked = 0;
  await page.route(/\/api\/ledger\/trips\/trip_d1\/card/, (r) => { asked++; return r.fulfill(j(EXTRAS)); });
  const card = page.getByTestId("trip-receipt-canvas"), says = page.getByTestId("trip-receipt-says");
  const open = async () => { await page.goto("/activity/trips/trip_d1"); await page.getByTestId("trip-card-open").click(); };
  const full = page.getByRole("button", { name: "Full details" }), priv = page.getByRole("button", { name: "Private" }), save = page.getByRole("button", { name: "Save image" });
  const shot = async (name: string) => {
    if (!SHOTS) return;
    await page.getByRole("dialog").screenshot({ path: path.join(SHOTS, `sheet-${name}.png`) });
    const [f] = await Promise.all([page.waitForEvent("download"), save.click()]);
    await f.saveAs(path.join(SHOTS, `card-${name}.png`));
  };
  await open();
  await expect(priv).toHaveAttribute("aria-pressed", "true");
  await expect(card).not.toHaveAttribute("aria-label", /North loop|Pine Hollow|Example Charging|Route map|\$/);
  await expect(says).toContainText("No places and no map.");
  expect(asked).toBe(0); // nothing about places is even loaded for a private card
  await shot("private");
  await full.click();
  await expect(full).toHaveAttribute("aria-pressed", "true");
  for (const w of [/North loop/, /Oct 3 to Oct 6/, /Pine Hollow area to Lake Foo area/, /Example Charging Midway/, /Route map/, /249 mi/, /516 mi/, /\$55\.44/]) await expect(card).toHaveAttribute("aria-label", w);
  await expect(says).toContainText("around home, the start, the end and your stops");
  await expect(says).not.toContainText("No places");
  await expect(save).toBeEnabled({ timeout: 20_000 });
  await shot("full");
  await page.getByTestId("trip-card-map").uncheck();
  await page.getByTestId("trip-card-places").uncheck();
  await expect(full).toHaveAttribute("aria-pressed", "false");
  await expect(priv).toHaveAttribute("aria-pressed", "false");
  await expect(card).not.toHaveAttribute("aria-label", /Pine Hollow|Example Charging|Route map/);
  await expect(card).toHaveAttribute("aria-label", /North loop/);
  await open();
  await expect(page.getByTestId("trip-card-name")).toBeChecked();
  await expect(page.getByTestId("trip-card-map")).not.toBeChecked();
  await priv.click();
  await expect(card).not.toHaveAttribute("aria-label", /North loop|\$/);
});

test("places that can't be loaded are left out, and the sheet says so", async ({ page }) => {
  await setup(page);
  await page.route(/\/api\/ledger\/trips\/trip_d1\/card/, (r) => r.fulfill(j({ error: "x" }, 500)));
  await page.goto("/activity/trips/trip_d1");
  await page.getByTestId("trip-card-open").click();
  await expect(page.getByTestId("trip-card-name")).toHaveCount(0); // no name to show
  await page.getByRole("button", { name: "Full details" }).click();
  await expect(page.getByTestId("trip-card-missing")).toContainText("The places and map couldn't be loaded", { timeout: 15_000 });
  await expect(page.getByTestId("trip-receipt-says")).toContainText("No places and no map.");
  await expect(page.getByRole("button", { name: "Save image" })).toBeEnabled();
  // This trip has no name to switch off: turning the rest off is Private, and nothing waits for the next trip that has one.
  for (const k of ["places", "map", "exact", "cost"]) await page.getByTestId(`trip-card-${k}`).uncheck();
  await expect(page.getByRole("button", { name: "Private" })).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => localStorage.getItem("rivolt.tripCard.u-sample"))).not.toContain("true");
});

test("the card names the truck that made the trip, or none", async ({ page }) => {
  await setup(page);
  let owned = [{ id: "a", rivian_vehicle_id: "other-truck", model: "R1S" }, { id: "b", rivian_vehicle_id: VEHICLE_ID, model: "R1T" }];
  await page.route(/\/api\/vehicles\/owned/, (r) => r.fulfill(j({ vehicles: owned })));
  const card = page.getByTestId("trip-receipt-canvas");
  await page.goto("/activity/trips/trip_d1");
  await page.getByTestId("trip-card-open").click();
  await expect(card).toHaveAttribute("aria-label", /R1T/);
  owned = owned.slice(0, 1);
  await page.reload();
  await page.getByTestId("trip-card-open").click();
  await expect(card).toHaveAttribute("aria-label", /RIVOLT · TRIP/);
  await expect(card).not.toHaveAttribute("aria-label", /R1[ST]/);
});

test("the charge list fails: no false zero, and the card doesn't call the figure the whole cost", async ({ page }) => {
  const days = TRIP.days.map((d) => ({ ...d, unpriced_sessions: 0, ...(d.date === "2026-10-04" ? {} : { cost: 20 }) }));
  await setup(page, true, { ...TRIP, trip: { ...TRIP.trip, unpriced_sessions: 0 }, days });
  await page.route(/\/api\/charges\?/, (r) => r.fulfill(j({ error: "x" }, 500)));
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByText(/The cost may leave out a charge with no price/)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("whole-trip")).not.toContainText("$0.00");
  await page.getByTestId("trip-card-open").click();
  await page.getByTestId("trip-card-cost").check();
  await expect(page.getByTestId("trip-receipt-canvas")).toHaveAttribute("aria-label", /Priced charges/);
});

test("a failed plug-in too short to be listed doesn't make the cost incomplete", async ({ page }) => {
  const days = TRIP.days.map((d) => ({ ...d, unpriced_sessions: 0 }));
  const charges = CHARGES.filter((c) => c.ID !== "f1").map((c) => (c.ID === "hotel" ? { ...c, CostSource: "user" } : c));
  await setup(page, true, { ...TRIP, trip: { ...TRIP.trip, unpriced_sessions: 0 }, days }, charges);
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByTestId("whole-trip")).toContainText("$0.00"); // the free day
  await page.getByTestId("trip-card-open").click();
  await page.getByTestId("trip-card-cost").check();
  await expect(page.getByTestId("trip-receipt-canvas")).toHaveAttribute("aria-label", /Charging cost/);
});

test("the card of a very long trip is paper to its end", async ({ page }) => {
  const one = TRIP.days[0];
  await setup(page, true, { ...TRIP, days: Array.from({ length: 58 }, () => one) });
  await page.goto("/activity/trips/trip_d1");
  await page.getByTestId("trip-card-open").click();
  const canvas = page.getByTestId("trip-receipt-canvas");
  await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) => c.height)).toBeGreaterThan(6000);
  // A blank spot of the paper, just above the scalloped edge.
  expect(await canvas.evaluate((c: HTMLCanvasElement) => [...c.getContext("2d")!.getImageData(60, c.height - 80, 1, 1).data])).toEqual([245, 242, 234, 255]);
});

test("a trip gets a name, the list and the page say it, a private card doesn't, and clearing it brings the dates back", async ({ page }) => {
  let name = "", fail = false;
  const sent: string[] = [];
  await setup(page);
  const trip = () => ({ ...TRIP.trip, ...(name && { name }) });
  await page.route(/\/api\/ledger\/trips/, (r) => {
    const p = new URL(r.request().url()).pathname;
    if (r.request().method() === "PUT") {
      expect(p).toBe("/api/ledger/trips/trip_d1/name");
      if (fail) return r.fulfill(j({ error: "x" }, 500));
      sent.push(r.request().postDataJSON().name);
      name = sent.at(-1)!.trim();
      return r.fulfill(j({ name }));
    }
    return r.fulfill(p === "/api/ledger/trips" ? j({ version: 1, tz: "UTC", currency: "USD", trips: [trip()] }) : j({ ...TRIP, trip: trip() }));
  });
  const title = page.getByRole("heading", { level: 1 }), field = page.getByRole("textbox", { name: "Trip name" });
  await page.goto("/activity/trips/trip_d1");
  await expect(title).toHaveText("Oct 3 to Oct 6");
  await page.getByTestId("trip-rename").click();
  await expect(field).toBeFocused();
  await expect(field).toHaveAttribute("placeholder", "Oct 3 to Oct 6");
  await field.fill("Pine Hollow weekend");
  fail = true;
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("alert")).toContainText("wasn't saved", { timeout: 15_000 });
  await expect(field).toHaveValue("Pine Hollow weekend");
  fail = false;
  await field.press("Enter");
  await expect(title).toHaveText("Pine Hollow weekend");
  await expect(field).toHaveCount(0);
  await expect(page.getByTestId("trip-dates")).toHaveText("Oct 3 to Oct 6, 4 days");
  await expect(page.getByTestId("trip-rename")).toBeFocused();
  await page.getByTestId("trip-card-open").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog")).not.toContainText("Pine Hollow");
  await expect(page.getByRole("dialog").getByRole("img").first()).toHaveAttribute("aria-label", /^(?!.*Pine Hollow).*Oct 3 to Oct 6/);
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Back to Activity" }).click();
  await expect(page.locator("[data-road-trip]")).toContainText("Pine Hollow weekend");
  await expect(page.locator("[data-road-trip]")).toContainText("Oct 3 to Oct 6 · 516 mi");
  await page.locator("[data-road-trip]").click();
  await page.getByTestId("trip-rename").click();
  await field.fill("");
  await field.press("Enter");
  await expect(title).toHaveText("Oct 3 to Oct 6");
  expect(sent).toEqual(["Pine Hollow weekend", ""]);
});

test("several charges with no price: one link, to the first of them", async ({ page }) => {
  const insights = [{ code: "unpriced", detail: "2 charges have no price, so the cost is incomplete.", charge_ids: ["hotel", "ok2"] }];
  await setup(page, true, { ...TRIP, insights });
  await page.goto("/activity/trips/trip_d1");
  const row = page.locator('[data-insight="unpriced"]');
  await expect(row).toHaveText("2 charges have no price, so the cost is incomplete. Add the first price");
  await expect(row.getByRole("link")).toHaveCount(1);
  await expect(row.getByRole("link")).toHaveAttribute("href", "/charges/hotel");
});

test("in the demo: the list opens the page, everything stays under /demo, and nothing can be changed", async ({ page }) => {
  const days = TRIP.days.map((d) => ({ ...d, plans: (d.plans as object[]).map((p) => ({ ...p, status: "suggested" })) }));
  const calls = await setup(page, true, { ...TRIP, days }, CHARGES, true);
  const owned: string[] = [];
  page.on("request", (r) => { if (r.url().includes("/api/vehicles/owned")) owned.push(r.url()); });
  await page.goto("/demo/activity");
  await expect(page.getByRole("link", { name: "New trip" })).toHaveCount(0);
  await page.locator("[data-road-trip]").click();
  await expect(page).toHaveURL(/\/demo\/activity\/trips\/trip_d1$/);
  const trip = page.getByTestId("whole-trip");
  await expect(page.getByTestId("trip-totals")).toContainText("516 mi");
  await expect(page.locator('[data-trip-plan="suggested"]')).toContainText("it isn't confirmed.");
  await expect(page.locator('[data-insight="unpriced"]')).toContainText("1 charge has no price");
  await expect(trip.getByRole("button", { name: /^(Rename|Share|Delete trip)$/ })).toHaveCount(0);
  await expect(trip.getByRole("link", { name: /Edit activities|Add its price|Add the first price|Confirm it/ })).toHaveCount(0);
  const hrefs = await trip.getByRole("link").evaluateAll((a) => a.map((x) => x.getAttribute("href") ?? ""));
  expect(hrefs.length).toBeGreaterThan(5);
  expect(hrefs.filter((h) => !h.startsWith("/demo/"))).toEqual([]);
  await trip.getByRole("link", { name: "Back to Activity" }).click();
  await expect(page).toHaveURL(/\/demo\/activity$/);
  expect(new Set(calls)).toEqual(new Set(["/api/ledger/trips", "/api/ledger/trips/trip_d1"]));
  expect(owned).toEqual([]);
  for (const p of ["new", "trip_d1/edit"]) {
    await page.goto(`/demo/activity/trips/${p}`);
    await expect(page.getByText(/not found|doesn't exist|can't find/i).first()).toBeVisible();
  }
});

test("off: no list, no request, and the address is a 404", async ({ page }) => {
  const calls = await setup(page, false);
  await page.goto("/activity");
  await expect(page.locator("[data-ui-feed]")).toBeVisible();
  await expect(page.locator("[data-road-trip]")).toHaveCount(0);
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByTestId("whole-trip")).toHaveCount(0);
  await expect(page.getByText(/not found|doesn't exist|can't find/i).first()).toBeVisible();
  expect(calls).toEqual([]);
});

for (const [name, width] of [["phone", 393], ["desktop", 1440]] as const)
  for (const theme of ["light", "dark"] as const)
    test(`${name}, ${theme}: nothing runs off the side`, async ({ page }) => {
      await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), theme);
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width, height: 900 });
      await setup(page, true, { ...TRIP, trip: { ...TRIP.trip, name: "Pine Hollow and the long way home" } });
      await page.goto("/activity/trips/trip_d1");
      await expect(page.getByTestId("trip-trouble")).toBeVisible();
      await expect(page.getByTestId("trip-dates")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      if (SHOTS) { await quiet(page); await page.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`), fullPage: true }); }
    });

// A browser test because the lanes are laid out from the real map's projection: without them the way back, drawn over the same road, hides
// the way there.
async function sameRoadBothWays(page: import("@playwright/test").Page) {
  await page.emulateMedia({ colorScheme: "light" });
  await setup(page);
  const reversed = (a: (typeof DRIVES)[number], id: string, started: string) => ({ ...a, ID: id, StartedAt: started, StartLat: a.EndLat, StartLon: a.EndLon, EndLat: a.StartLat, EndLon: a.StartLon,
    RoutePolyline: enc(wavy([a.StartLat, a.StartLon], [a.EndLat, a.EndLon], a.ID === "d1" ? -0.3 : -0.2).reverse()) });
  await page.route(/\/api\/drives\?/, (r) => r.fulfill(j([...DRIVES.slice(0, 3), reversed(DRIVES[1], "d4", DRIVES[3].StartedAt), reversed(DRIVES[0], "d5", DRIVES[4].StartedAt)])));
  await page.goto("/activity/trips/trip_d1");
  const map = page.locator("[data-map-drawn]").first();
  await map.scrollIntoViewIfNeeded();
  await expect(map).not.toHaveAttribute("data-map-drawn", "0");
  return map;
}

test("there and back over one road show as two lines", async ({ page }) => {
  const map = await sameRoadBothWays(page);
  // Pixels of each way's colour, as drawn on the light map.
  const drawn = async () => page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    const near = (i: number, rgb: number[]) => Math.hypot(d[i] - rgb[0], d[i + 1] - rgb[1], d[i + 2] - rgb[2]) < 30;
    let out = 0, back = 0;
    for (let i = 0; i < d.length; i += 4) { if (near(i, [4, 120, 87])) out++; if (near(i, [37, 99, 235])) back++; }
    return Math.min(out, back);
  }, `data:image/png;base64,${(await map.screenshot()).toString("base64")}`);
  await expect.poll(drawn).toBeGreaterThan(60); // a 3 px lane this long has well over 60 px of its own colour; hidden, it has none
});

// The lanes are 6.5 px apart, inside one press area: a tap on a lane must open that lane's drive, not the one drawn over it.
for (const [way, rgb, other, ids] of [["way there", [4, 120, 87], [37, 99, 235], "d1|d2"], ["way back", [37, 99, 235], [4, 120, 87], "d4|d5"]] as const)
  test(`a tap on the ${way} opens a drive of the ${way}`, async ({ page }) => {
    const map = await sameRoadBothWays(page);
    // The inner side of this way's lane, where the other way is inside the same press area: from the lane's middle it is just outside.
    const find = async () => page.evaluate(async ({ src, rgb, other }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height }).getContext("2d")!;
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height).data;
      const is = (x: number, y: number, want: readonly number[]) => { const i = (y * img.width + x) * 4; return Math.hypot(d[i] - want[0], d[i + 1] - want[1], d[i + 2] - want[2]) < 30; };
      const found: { x: number; y: number }[] = [];
      for (let y = 10; y < img.height - 10; y++) for (let x = 10; x < img.width - 10; x++) {
        if (!is(x, y, rgb)) continue;
        let beside = false;
        for (let dy = -4; dy <= 4 && !beside; dy++) for (let dx = -4; dx <= 4 && !beside; dx++) beside = Math.hypot(dx, dy) <= 4 && is(x + dx, y + dy, other);
        if (beside) found.push({ x, y });
      }
      return found[Math.floor(found.length / 2)] ?? null;
    }, { src: `data:image/png;base64,${(await map.screenshot({ scale: "css" })).toString("base64")}`, rgb, other });
    await expect.poll(find).not.toBeNull();
    await map.click({ position: (await find())! });
    await expect(page).toHaveURL(new RegExp(`/drives/(${ids})$`));
  });
