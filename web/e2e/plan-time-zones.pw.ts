import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A plan's times across time zones, the iPhone app's rule: the arrival is on the destination's clock, both zones are named when the two clocks
// differ, and a trip on the viewer's own clock names none. The stops on the way are on the clock the trip left on.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const withTimes = (depart: string, stopIn: string, stopOut: string, arrive: string) => {
  const r = DEMO_PLAN.Routes[0];
  const [a, b, c] = r.Waypoints;
  return {
    ...DEMO_PLAN,
    Routes: [{ ...r, Waypoints: [{ ...a, DepartureTimeUTC: depart }, { ...b, ArrivalTimeUTC: stopIn, DepartureTimeUTC: stopOut }, { ...c, ArrivalTimeUTC: arrive }] }],
  };
};
// Leaves 15:00Z, one stop 18:00 to 18:25Z, arrives 23:40Z in Los Angeles (3:40 PM PST).
const PLAN = { ...withTimes("2026-11-14T15:00:00Z", "2026-11-14T18:00:00Z", "2026-11-14T18:25:00Z", "2026-11-14T23:40:00Z"), destination_tz: "America/Los_Angeles" };
const ends = { origin: pt("Oklahoma City", 35.47, -97.52), destination: pt("Los Angeles", 34.05, -118.24) };
const day = (index: number, plan: unknown, depart_at: string, arrive_at: string, end_tz: string, over?: string) => ({
  index, plan, depart_at, arrive_at, end_tz,
  start: { latitude: 35.47, longitude: -97.52, label: "A" },
  end: { latitude: 35.08, longitude: -106.65, label: "B" },
  departure_soc: 80, arrival_soc: 24, destination_reached: true, soc_below_limit: false,
  ...(over ? { overnight: { name: over, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  costs: DEMO_PLAN.costs,
});
const DAYS = {
  kind: "multiday",
  days: [
    day(1, withTimes("2026-11-14T15:00:00Z", "2026-11-14T18:00:00Z", "2026-11-14T18:25:00Z", "2026-11-14T23:40:00Z"), "2026-11-14T15:00:00Z", "2026-11-14T23:40:00Z", "America/Denver", "Albuquerque"),
    day(2, withTimes("2026-11-15T15:00:00Z", "2026-11-15T18:00:00Z", "2026-11-15T18:25:00Z", "2026-11-15T23:40:00Z"), "2026-11-15T15:00:00Z", "2026-11-15T23:40:00Z", "America/Los_Angeles"),
  ],
  total: { distance_meters: 1_900_000, drive_duration_sec: 90_000, charging_duration_sec: 6_000 },
  destination_tz: "America/Los_Angeles",
};

type Look = { zone: string; width?: number; scheme?: "light" | "dark"; keys?: string[] };
async function opened(browser: Browser, saved: object, { zone, width = 1280, scheme = "dark", keys = ["plan_v2"] }: Look): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: width < 500 ? 852 : 900 }, colorScheme: scheme, timezoneId: zone });
  const page = await ctx.newPage();
  await stubApi(page, { designPreview: keys });
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(PLAN)));
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-z", name: "West", inputs: { ...ends, extra_stops: [], overnight_flags: [] }, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", ...saved }])));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /West/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  return page;
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

// How many lines the arrival takes, and whether it ends inside its own column (before the distance).
const arriveCell = (page: Page) =>
  page.locator("[data-plan-arrive]").evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return { lines: new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size, inside: r.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5 };
  });

// What each viewer reads: start, stop, end.
const VIEWERS = [
  { zone: "America/Chicago", start: "9:00 AM CST", stop: "12:00 PM CST", out: "12:25 PM CST", end: "3:40 PM PST" },
  { zone: "America/New_York", start: "10:00 AM EST", stop: "1:00 PM EST", out: "1:25 PM EST", end: "3:40 PM PST" },
  { zone: "America/Los_Angeles", start: "7:00 AM", stop: "10:00 AM", out: "10:25 AM", end: "3:40 PM" },
] as const;

for (const v of VIEWERS) {
  for (const keys of [["plan_v2"], []]) {
    test(`a plan that ends in Pacific time, read in ${v.zone}${keys.length ? "" : ", plan_v2 off"}`, async ({ browser }) => {
      const page = await opened(browser, {}, { zone: v.zone, keys });
      await page.getByRole("button", { name: "Plan trip" }).click();
      const rows = page.locator("[data-plan-timeline] li");
      await expect(rows.first()).toContainText(`${v.start} depart`);
      const stop = page.locator("[data-plan-timeline] li[data-kind='stop']");
      await expect(stop).toContainText(v.stop);
      // The list names no zone at the end: it says where the clock changes.
      await expect(rows.last()).toContainText(`${v.end.replace(" PST", "")} arrive`);
      await expect(page.locator("[data-plan-hero]")).toContainText(`Arrive${v.end}`);
      await stop.getByRole("button").first().click();
      await expect(page.locator("[data-plan-stop-detail]")).toContainText(`Leave${v.out}`);
      if (v.zone === "America/Los_Angeles") expect(await page.locator("[data-plan-contents]").innerText()).not.toMatch(/\d [AP]M [A-Z]{3}\b/);
      await page.context().close();
    });
  }
}

test("a saved trip with a hotel night reopens with each day on the clock of its places", async ({ browser }) => {
  const page = await opened(browser, { plan: DAYS }, { zone: "America/Chicago" });
  const days = page.locator("[data-day-card]");
  await expect(days).toHaveCount(2);
  await expect(days.first()).toContainText(/Depart 9:00\sAM\sCST at 80%.*arrive about 4:40\sPM\sMST at 24%/);
  await expect(page.locator("[data-overnight-row]")).toContainText(/Arrive about 4:40\sPM\sMST at 24%/);
  await expect(days.nth(1)).toContainText(/Depart 8:00\sAM\sMST at 80%.*arrive about 3:40\sPM\sPST at 24%/);
  // The day's own itinerary says the same.
  const rows = days.nth(1).locator("[data-plan-timeline] li");
  await expect(rows.first()).toContainText("8:00 AM MST depart");
  await expect(days.nth(1).locator("[data-plan-timeline] li[data-kind='stop']")).toContainText("11:00 AM MST");
  await expect(rows.last()).toContainText("3:40 PM arrive");
  await page.context().close();
});

test("a saved trip from before the plan named zones stays on the viewer's clock", async ({ browser }) => {
  const old = { ...DAYS, destination_tz: undefined, days: DAYS.days.map((d) => ({ ...d, end_tz: undefined })) };
  const page = await opened(browser, { plan: old }, { zone: "America/Chicago" });
  await expect(page.locator("[data-day-card]").first()).toContainText(/Depart 9:00\sAM at 80%.*arrive about 5:40\sPM at 24%/);
  expect(await page.locator("[data-day-card]").first().innerText()).not.toMatch(/\d\s[AP]M [A-Z]{3}\b/);
  await page.context().close();
});

test("the arrival with its zone stays in its own column at every desktop width", async ({ browser }) => {
  const page = await opened(browser, {}, { zone: "America/Chicago" });
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.locator("[data-plan-arrive]")).toHaveText("3:40 PM PST");
  for (const width of [700, 820, 1024, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect((await arriveCell(page)).inside, `at ${width}`).toBe(true);
  }
  await page.context().close();
});

for (const scheme of ["light", "dark"] as const) {
  test(`the named zones fit on a phone, one line each · ${scheme}`, async ({ browser }) => {
    const page = await opened(browser, {}, { zone: "America/Chicago", width: 393, scheme });
    await page.getByRole("button", { name: "Plan trip" }).click();
    await expect(page.locator("[data-plan-arrive]")).toHaveText("3:40 PM PST");
    await page.locator("[data-plan-sheet-handle]").click();
    expect(await arriveCell(page)).toEqual({ lines: 1, inside: true });
    await noOverflow(page);
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(SHOTS, `plan-zones-phone-${scheme}.png`) });
    await page.context().close();
  });

  test(`the zones on a desktop plan and a two-day trip, pictures · ${scheme}`, async ({ browser }) => {
    const one = await opened(browser, {}, { zone: "America/Chicago", scheme });
    await one.getByRole("button", { name: "Plan trip" }).click();
    await expect(one.locator("[data-plan-hero]")).toContainText("3:40 PM PST");
    await one.waitForTimeout(900);
    await one.screenshot({ path: path.join(SHOTS, `plan-zones-desktop-${scheme}.png`) });
    await one.context().close();
    const two = await opened(browser, { plan: DAYS }, { zone: "America/Chicago", width: 393, scheme });
    await expect(two.locator("[data-day-card]")).toHaveCount(2);
    await noOverflow(two);
    await two.locator("[data-overnight-row]").scrollIntoViewIfNeeded();
    await two.waitForTimeout(900);
    await two.screenshot({ path: path.join(SHOTS, `plan-zones-days-${scheme}.png`), fullPage: true });
    await two.context().close();
  });
}
