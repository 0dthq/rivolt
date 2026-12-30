import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";

// Activity's Trips choice, and the trips in its feed. Everything here is made up. SHOTS_DIR makes the owner's stills.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const NOW = "2026-10-21T18:00:00Z";
const plus = (start: string, min: number) => new Date(Date.parse(start) + min * 60_000).toISOString();
const drive = (id: string, start: string, min: number, mi: number) => ({
  ID: id, VehicleID: VEHICLE_ID, StartedAt: start, EndedAt: plus(start, min), StartSoCPct: 80, EndSoCPct: 60, StartOdometerMi: 0, EndOdometerMi: mi, DistanceMi: mi,
  StartLat: 41, StartLon: -101, EndLat: 41.5, EndLon: -101.5, MaxSpeedMph: 70, AvgSpeedMph: 55, EnergyUsedKWh: mi / 2.4, Source: "live",
});
const charge = (id: string, start: string, min: number, kwh: number, cost: number, kind: "dcfc" | "ac") => ({
  ID: id, VehicleID: VEHICLE_ID, StartedAt: start, EndedAt: plus(start, min), StartSoCPct: 30, EndSoCPct: 80, EnergyAddedKWh: kwh, MilesAdded: 0, MaxPowerKW: kind === "dcfc" ? 180 : 9, AvgPowerKW: 0,
  FinalState: "charging_complete", Lat: 41.5, Lon: -101.5, Source: "live", Cost: cost, Currency: "USD", PricePerKWh: 0, kind, place: "away", cost_source_effective: cost ? "user" : "unknown",
});
const DRIVES = [
  drive("d1", "2026-10-09T14:00:00Z", 125, 128), drive("d2", "2026-10-11T15:00:00Z", 130, 131), drive("d3", "2026-10-11T18:00:00Z", 60, 57),
  drive("d4", "2026-10-14T13:00:00Z", 22, 12), drive("d5", "2026-10-17T14:00:00Z", 140, 142), drive("d6", "2026-10-18T19:00:00Z", 135, 139), drive("d7", "2026-10-20T13:00:00Z", 24, 13),
];
const CHARGES = [charge("c1", "2026-10-09T16:20:00Z", 42, 66, 31.2, "dcfc"), charge("c2", "2026-10-11T17:15:00Z", 35, 58, 0, "dcfc"), charge("c3", "2026-10-18T17:40:00Z", 38, 61, 29.4, "dcfc")];
const trip = (id: string, from: string, to: string, o: object = {}) => ({
  trip_id: id, vehicle_id: VEHICLE_ID, started_at: from, ended_at: to, miles: 281, drive_ids: [], charge_ids: [], fast_sessions: 1, kwh_used: 117, kwh_added: 61, cost: 29.4, estimated_share: 0, unpriced_sessions: 0, efficiency_mi_per_kwh: 2.4, ...o,
});
const NORTH = trip("trip_d1", "2026-10-09T14:00:00Z", "2026-10-11T19:00:00Z", { miles: 316, fast_sessions: 2, cost: 44.7, estimated_share: 0.302, unpriced_sessions: 1 });
const LAKE = trip("own_lake", "2026-10-17T14:00:00Z", "2026-10-18T21:15:00Z", { name: "Lake weekend", own: true });

const eff = (key: string, label: string, efficiency: number, drives: number) => ({ key, label, distance: drives * 18, energy_kwh: (drives * 18) / efficiency, efficiency, drives, not_enough_data: false });
const EFFICIENCY = {
  units: "imperial", distance_unit: "mi", efficiency_unit: "mi/kWh", min_bucket_distance: 25, total: eff("total", "All drives", 2.31, 34),
  by_temperature: [eff("lt32", "Below 32°F", 1.62, 6), eff("32_50", "32–50°F", 1.95, 8), eff("50_68", "50–68°F", 2.28, 11), eff("68_86", "68–86°F", 2.52, 9)],
  by_speed: [eff("city", "City (under 35 mph)", 2.6, 7), eff("suburb", "Suburban (35–55 mph)", 2.45, 12), eff("highway", "Highway (55–70 mph)", 2.15, 15)],
  by_drive_mode: [eff("everyday", "All-Purpose", 2.38, 22), eff("conserve", "Conserve", 2.62, 12)], excluded: { no_energy: 0, duplicates: 0, no_temperature: 0, no_drive_mode: 0 },
};

type Answer = { status?: number; trips?: object[] };
async function setup(page: Page, o: { keys?: string[]; period?: object; answer?: (from: string) => Answer | Promise<Answer>; drives?: object[]; theme?: string } = {}) {
  await page.addInitScript(([p, theme]) => {
    if (!localStorage.getItem("rivolt.period")) localStorage.setItem("rivolt.period", p);
    localStorage.setItem("rivolt.theme", theme);
  }, [JSON.stringify(o.period ?? { kind: "month", offset: 0 }), o.theme ?? "dark"]);
  await stubApi(page, { designPreview: o.keys ?? ["whole_trip", "own_trips"] });
  await page.clock.setFixedTime(NOW); // after the stub, which pins its own
  await page.route(/\/api\/drives\?/, (r) => r.fulfill(j(o.drives ?? DRIVES)));
  await page.route(/\/api\/charges\?/, (r) => r.fulfill(j(o.drives ? [] : CHARGES)));
  const asked: string[] = [];
  await page.route(/\/api\/ledger\/trips\?/, async (r) => {
    const from = new URL(r.request().url()).searchParams.get("from")!;
    asked.push(from);
    const a = (await o.answer?.(from)) ?? { trips: [LAKE, NORTH] };
    await r.fulfill(a.status ? j({ error: "down" }, a.status) : j({ version: 1, tz: "UTC", currency: "USD", trips: a.trips }));
  });
  return asked;
}
const choice = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const views = (page: Page) => page.getByRole("group", { name: "View" });
const day = (page: Page, d: string) => page.locator(`section[aria-label="${d}"]`);

test("under All a trip is one line on the day it ended, above that day's drives", async ({ page }) => {
  await setup(page);
  await page.goto("/activity");
  await expect(day(page, "2026-10-11").locator("li").first()).toHaveAttribute("data-kind", "trip");
  await expect(day(page, "2026-10-11").locator("[data-kind]")).toHaveCount(4); // the trip, two drives and a charge
  const north = day(page, "2026-10-11").locator("[data-road-trip]");
  await expect(north).toContainText("Oct 9 to Oct 11");
  await expect(north).toContainText("316 mi · 2 fast charges · 1 with no price");
  await expect(north.locator("[data-estimate]")).toHaveText("Includes $13.50 estimated"); // a line of its own, without a dot
  await expect(north).toContainText("$44.70");
  await expect(day(page, "2026-10-18").locator("[data-road-trip]")).toContainText("Lake weekend");
  await expect(page.locator("[data-road-trip]")).toHaveCount(2);
  await expect(page.getByText("Trips", { exact: true })).toHaveCount(1); // the choice; the frame above the feed is gone
  await expect(page.getByRole("link", { name: "New trip" })).toHaveCount(0);
  await expect(page.getByText("Drives, charges and trips, newest first")).toHaveCount(1);
  for (const f of ["Drives", "Charges"]) {
    await choice(page, f).click();
    await expect(page.locator("[data-ui-feed]")).toBeVisible();
    await expect(page.locator("[data-road-trip]")).toHaveCount(0);
  }
});

test("a trip that runs past the period is on its last day in it, and one from the month before on the day it ended", async ({ page }) => {
  const asked = await setup(page, {
    period: { kind: "month", offset: -1 }, drives: [drive("s1", "2026-09-12T14:00:00Z", 30, 20)],
    answer: () => ({ trips: [trip("late", "2026-09-29T14:00:00Z", "2026-10-02T20:00:00Z"), trip("early", "2026-08-30T14:00:00Z", "2026-09-02T20:00:00Z"), trip("older", "2026-08-10T14:00:00Z", "2026-08-12T20:00:00Z")] }),
  });
  await page.goto("/activity");
  await expect(day(page, "2026-09-30").locator("[data-road-trip]")).toHaveAttribute("href", "/activity/trips/late");
  await expect(day(page, "2026-09-02").locator("[data-road-trip]")).toHaveAttribute("href", "/activity/trips/early");
  await expect(page.locator("[data-road-trip]")).toHaveCount(2);
  expect(asked[0] < "2026-08-30").toBe(true);
});

test("Trips has its own address, no view switch, and the earlier view comes back", async ({ page }) => {
  await setup(page);
  await page.goto("/activity");
  for (const [button, param] of [["Table", "table"], ["Map", "map"]] as const) {
    await views(page).getByRole("button", { name: button }).click();
    await choice(page, "Trips").click();
    await expect(page).toHaveURL(new RegExp(`view=${param}&f=trips$`));
    await expect(page.getByTestId("road-trips").getByRole("link")).toHaveCount(2);
    await expect(views(page)).toHaveCount(0);
    await expect(page.locator("[data-activity-view], [data-ui-feed]")).toHaveCount(0);
    await choice(page, "All").click();
    await expect(views(page).getByRole("button", { name: button, pressed: true })).toBeVisible();
    await expect(page.locator(`[data-activity-view="${param}"]`)).toBeVisible();
  }
  await choice(page, "Trips").click();
  await page.reload();
  await expect(choice(page, "Trips")).toHaveAttribute("aria-selected", "true");
  const rows = page.getByTestId("road-trips").getByRole("link");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("Lake weekend");
  await expect(rows.first()).toContainText("Oct 17 to Oct 18 · 281 mi · 1 fast charge");
  await page.goto("/activity?view=efficiency&f=trips");
  await expect(rows).toHaveCount(2);
  await choice(page, "All").click();
  await expect(views(page).getByRole("button", { name: "Feed", pressed: true })).toBeVisible();
});

// Both taps in one task: the second lands before the page has drawn the first one's address change.
const tapAtOnce = (page: Page, first: string, second: string) =>
  page.evaluate((names) => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Filter"] button, [data-activity-views] button')];
    const found = names.map((n) => buttons.find((b) => b.textContent?.trim() === n)!);
    for (const b of found) b.click();
  }, [first, second]);

test("a tap right after another keeps what the first one chose @webkit", async ({ page }) => {
  await setup(page);
  for (const [first, second, address] of [
    ["Table", "Trips", "?view=table&f=trips"],
    ["Charges", "Map", "?f=charges&view=map"],
    ["Map", "Drives", "?view=map&f=drives"],
    ["Drives", "All", ""],
  ]) {
    await page.goto("/activity");
    await expect(page.locator("[data-ui-feed]")).toBeVisible();
    await tapAtOnce(page, first, second);
    await expect.poll(() => new URL(page.url()).search, `${first} then ${second}`).toBe(address);
  }
});

test("Efficiency shows Drives, another choice leaves it for its list, and the earlier choice is back in the feed", async ({ page }) => {
  await setup(page);
  await page.route("**/api/insights/efficiency*", (r) => r.fulfill(j(EFFICIENCY)));
  await page.goto("/activity");
  const view = (name: string) => views(page).getByRole("button", { name });
  const selected = (name: string) => expect(choice(page, name)).toHaveAttribute("aria-selected", "true");
  for (const before of ["All", "Charges"]) {
    await choice(page, before).click();
    const place = await choice(page, before).boundingBox();
    await view("Efficiency").click();
    await expect(page.locator("[data-eff-state='ready']")).toBeVisible();
    await selected("Drives");
    await expect(choice(page, before)).toHaveAttribute("aria-selected", "false");
    expect(await choice(page, before).boundingBox()).toEqual(place);
    await choice(page, "Drives").click();
    await expect(page.locator("[data-eff-state='ready']")).toBeVisible();
    await view("Feed").click();
    await selected(before);
  }
  for (const next of ["All", "Charges", "Trips"]) {
    await view("Efficiency").click();
    await selected("Drives");
    await choice(page, next).click();
    await selected(next);
    await expect(page.locator("[data-eff-state]")).toHaveCount(0);
    if (next !== "Trips") await expect(page.getByRole("button", { name: "Feed", pressed: true })).toBeVisible();
  }
  await expect(page.getByTestId("road-trips").getByRole("link")).toHaveCount(2);
});

test("a trip opened from Trips leads back there, one from the feed to the feed, and a new one can be given up", async ({ page }) => {
  await setup(page);
  await page.goto("/activity?f=trips");
  await page.getByTestId("road-trips").getByRole("link").first().click();
  await expect(page).toHaveURL(/\/activity\/trips\/own_lake$/);
  await page.getByRole("link", { name: "Back to Activity" }).click();
  await expect(page).toHaveURL(/\/activity\?f=trips$/);
  await page.getByRole("link", { name: "New trip" }).click();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/activity\?f=trips$/);
  await choice(page, "All").click();
  await page.locator("[data-road-trip]").first().click();
  await page.getByRole("link", { name: "Back to Activity" }).click();
  await expect(page).toHaveURL(/\/activity$/);
});

test("no trip in the period, a read that fails, and a period longer than a year", async ({ page }) => {
  let down = true;
  await setup(page, { period: { kind: "month", offset: 0 }, answer: () => (down ? { status: 503 } : { trips: [] }) });
  await page.goto("/activity?f=trips");
  await expect(page.getByRole("alert")).toContainText("Couldn't load your trips");
  down = false;
  await page.getByRole("button", { name: "Try again" }).click();
  const none = page.getByTestId("road-trips-none");
  await expect(none).toContainText("No trips in October 2026.");
  await expect(none.getByRole("link", { name: "New trip" })).toBeVisible();
  await expect(page.getByText("From the last 12 months")).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem("rivolt.period", JSON.stringify({ kind: "all", offset: 0 })));
  await page.reload();
  await expect(none).toContainText("No trips so far.");
  await expect(none).toContainText("From the last 12 months.");
});

test("loading shows, then the list", async ({ page }) => {
  let answer = () => {};
  const wait = new Promise<void>((r) => { answer = r; });
  await setup(page, { answer: async () => { await wait; return { trips: [LAKE] }; } });
  await page.goto("/activity?f=trips");
  await expect(choice(page, "Trips")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("road-trips-none")).toHaveCount(0);
  await expect(page.getByTestId("road-trips")).toHaveCount(0);
  answer();
  await expect(page.getByTestId("road-trips").getByRole("link")).toHaveCount(1);
});

test("where trips are off there are three choices, and the address is All", async ({ page }) => {
  const asked = await setup(page, { keys: [] });
  await page.goto("/activity?f=trips");
  await expect(day(page, "2026-10-20")).toBeVisible();
  await expect(page.getByRole("tab")).toHaveText(["All", "Drives", "Charges"]);
  await expect(choice(page, "All")).toHaveAttribute("aria-selected", "true");
  await expect(views(page)).toBeVisible();
  expect(asked).toEqual([]);
});

test("the four choices fit on a phone, each on one line @webkit", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await setup(page);
  await page.goto("/activity?f=trips");
  await expect(page.getByTestId("road-trips")).toBeVisible();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveCount(4);
  const boxes = await tabs.evaluateAll((t) => t.map((e) => { const b = e.getBoundingClientRect(); return { y: b.y, h: b.height, right: b.right }; }));
  expect(new Set(boxes.map((b) => `${b.y} ${b.h}`)).size).toBe(1);
  expect(boxes[3].right).toBeLessThanOrEqual(393 - 12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
});

for (const theme of ["dark", "light"] as const) {
  test(`stills, ${theme}`, async ({ page }) => {
    test.skip(!SHOTS, "SHOTS_DIR not set");
    const shot = async (n: string) => {
      // Not in the middle of a colour change, nor before the route pictures on the screen are drawn.
      await expect.poll(() => page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && a instanceof CSSTransition).length
        + [...document.querySelectorAll('[data-route-thumb="empty"]')].filter((e) => e.getBoundingClientRect().top < innerHeight).length)).toBe(0);
      await page.screenshot({ path: path.join(SHOTS!, `${n}-${theme}.png`) });
    };
    let trips = [LAKE, NORTH];
    await setup(page, { theme, answer: () => ({ trips }) });
    await page.goto("/activity");
    await expect(page.locator("[data-kind]").first()).toBeVisible();
    await expect(page.getByText("Lake weekend")).toBeVisible();
    await shot("all");
    await page.route("**/api/insights/efficiency*", (r) => r.fulfill(j(EFFICIENCY)));
    await views(page).getByRole("button", { name: "Efficiency" }).click();
    await expect(page.locator("[data-eff-state='ready']")).toBeVisible();
    await shot("efficiency");
    await views(page).getByRole("button", { name: "Feed" }).click();
    if ((await choice(page, "Trips").count()) === 0) return; // a build from before the choice
    await choice(page, "Trips").click();
    await expect(page.getByTestId("road-trips")).toBeVisible();
    await shot("trips");
    trips = [];
    await page.reload();
    await expect(page.getByTestId("road-trips-none")).toBeVisible();
    await shot("none");
  });
}
