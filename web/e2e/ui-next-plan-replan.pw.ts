import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { DEMO_PLAN, stubApi } from "./stub";
import { e2eNow } from "./clock";

// Re-plan from here: a saved multi-day trip that is under way, planned again from the truck's position
// on an explicit tap, never by itself.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const night = (name: string) => ({ l2_kw: 7, until: "08:00", max_soc_pct: 80, name });
const REQUEST = {
  start_at: "2026-10-20T13:00:00Z",
  tz: "America/Chicago",
  origin: pt("Chicago", 41.88, -87.63),
  days: [
    { vias: [pt("Peoria", 40.69, -89.59)], end: pt("Des Moines", 41.59, -93.62), overnight: night("Des Moines") },
    { end: pt("North Platte", 41.12, -100.77), overnight: night("North Platte") },
    { end: pt("Denver", 39.74, -104.99) },
  ],
};
const day = (index: number, depart: string, from: string, to: string, over?: string) => ({
  index,
  plan: DEMO_PLAN,
  depart_at: depart,
  arrive_at: depart,
  start: { latitude: 41, longitude: -87, label: from },
  end: { latitude: 41, longitude: -93, label: to },
  departure_soc: 80,
  arrival_soc: 24,
  destination_reached: true,
  soc_below_limit: false,
  ...(over ? { overnight: { name: over, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  costs: DEMO_PLAN.costs,
});
const DAYS = [
  day(1, "2026-10-20T13:00:00Z", "Chicago", "Des Moines", "Des Moines"),
  day(2, "2026-10-21T12:30:00Z", "Des Moines", "North Platte", "North Platte"),
  day(3, "2026-10-22T12:30:00Z", "North Platte", "Denver"),
];
const TOTAL = { distance_meters: 1_900_000, drive_duration_sec: 90_000, charging_duration_sec: 6_000 };
const POSITION = { lat: 41.0, lon: -90.0, soc: 61, at: new Date(e2eNow()).toISOString() };

type Body = { origin_from_vehicle?: boolean; start_at?: string; starting_soc?: number; vehicle_id?: string; days: { vias?: unknown[] }[] };

async function open(page: Page, active: object, replan?: { status?: number; body: object }, days: object[] = DAYS, saved: { request?: object; inputs?: object } = { request: REQUEST }) {
  const reqs: Body[] = [];
  await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ rivian_vehicle_id: "sample", display_name: "Sample R1S", model: "R1S", pack_kwh: 135 }] } }));
  await page.route("**/api/trips/saved", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([{ id: "st-md", name: "Chicago to Denver", inputs: { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [pt("Peoria", 40.69, -89.59), pt("Des Moines", 41.59, -93.62), pt("North Platte", 41.12, -100.77)], overnight_flags: [false, true, true], ...saved.inputs }, plan: { kind: "multiday", request: saved.request, days, total: TOTAL }, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }]),
    }),
  );
  await page.route("**/api/trips/saved/st-md/active*", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 1, saved_trip_id: "st-md", kind: "multiday", day_count: 3, remaining_days: 3, ...active }) }));
  await page.route("**/api/trips/plan-multiday", (r) => {
    reqs.push(r.request().postDataJSON() as Body);
    return r.fulfill({ status: replan?.status ?? 200, contentType: "application/json", body: JSON.stringify(replan?.body ?? { days: [], total: TOTAL }) });
  });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Chicago to Denver/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  return reqs;
}

for (const v of [
  { n: "iphone", vp: { width: 390, height: 844 } },
  { n: "desktop", vp: { width: 1280, height: 900 } },
] as const) {
  test(`re-plan from here mid-drive: asks first, drops passed vias, plans from the truck · ${v.n}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: v.vp, colorScheme: "dark", timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    await stubApi(page);
    const reqs = await open(
      page,
      { state: "active", current_day: 1, phase: "driving", position: POSITION, vias_passed: [1] },
      { body: { days: [day(1, "2026-10-20T20:00:00Z", "Current location", "Des Moines", "Des Moines"), day(2, "2026-10-21T12:30:00Z", "Des Moines", "North Platte", "North Platte"), day(3, "2026-10-22T12:30:00Z", "North Platte", "Denver")], total: TOTAL, from_position: POSITION } },
    );
    const panel = page.locator("[data-replan]");
    await expect(panel).toContainText("You're on day 1 of 3.");
    // Nothing is planned until the user says so.
    expect(reqs).toHaveLength(0);
    await panel.getByRole("button", { name: "Re-plan from here" }).click();
    await expect(panel).toContainText("from your truck's current location and charge (61%). The original plan is kept for comparison.");
    await expect(panel).toContainText("Stops you've already passed are left out: Peoria.");
    expect(reqs).toHaveLength(0);
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, `replan-confirm-${v.n}-dark.png`), fullPage: true });
    await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
    await expect(page.locator("[data-replan-note]")).toContainText("Re-planned from day 1: from your truck at 61%");
    expect(reqs).toHaveLength(1);
    expect(reqs[0].origin_from_vehicle).toBe(true);
    expect(reqs[0].days).toHaveLength(3);
    expect(reqs[0].days[0].vias).toBeUndefined();
    expect(reqs[0].vehicle_id).toBe("sample");
    expect(reqs[0]).not.toHaveProperty("starting_soc");
    // The old snapshot warning is replaced by the re-plan note.
    await expect(page.getByText(/Showing saved snapshot/)).toHaveCount(0);
    await expect(page.locator("[data-day-card]")).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.waitForTimeout(600);
    await page.screenshot({ path: path.join(SHOTS, `replan-done-${v.n}-dark.png`), fullPage: true });
    const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).exclude(".maplibregl-map").analyze();
    const summary = res.violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
    expect(summary, summary.join("\n")).toEqual([]);
    await ctx.close();
  });
}

test("re-plan without a connected truck: says what is missing and keeps the saved days", async ({ page }) => {
  await stubApi(page, { rivian: "disconnected" });
  const asked = page.waitForRequest(/st-md\/active\?vehicle_id=sample$/);
  const reqs = await open(
    page,
    { state: "active", current_day: 1, phase: "driving", position: POSITION },
    { body: { days: [], total: { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 }, failed_day: 1, error: "day 1 could not be planned: the vehicle's owner did not answer", error_class: "outage" } },
  );
  const panel = page.locator("[data-replan]");
  await panel.getByRole("button", { name: "Re-plan from here" }).click();
  await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(panel.locator("[data-no-truck='disconnected']")).toContainText("Your Rivian is no longer connected. Reconnect it");
  await asked; // where that truck is, and planned for it
  expect(reqs[0].vehicle_id).toBe("sample");
  await expect(page.locator("[data-replan-note]")).toHaveCount(0);
  await expect(page.locator("[data-day-card]")).toHaveCount(3);
});

test("re-plan on the night: plans the next day from its departure with the projected charge, keeping day 1", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  await stubApi(page);
  const reqs = await open(
    page,
    { state: "active", current_day: 1, phase: "overnight", next_day: 2, next_depart_at: "2026-10-21T13:00:00Z", projected_soc: 80, position: POSITION },
    { body: { days: [day(1, "2026-10-21T13:00:00Z", "Des Moines", "North Platte", "North Platte"), day(2, "2026-10-22T12:30:00Z", "North Platte", "Denver")], total: TOTAL, from_position: POSITION } },
  );
  const panel = page.locator("[data-replan]");
  await expect(panel).toContainText("You're parked for the night; day 2 of 3 is next.");
  await panel.getByRole("button", { name: "Re-plan from here" }).click();
  await expect(panel).toContainText("the rest of the trip");
  await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(page.locator("[data-replan-note]")).toBeVisible();
  expect(reqs[0].days).toHaveLength(2);
  expect(reqs[0].start_at).toBe("2026-10-21T13:00:00Z");
  expect(reqs[0].starting_soc).toBe(80);
  expect(reqs[0].origin_from_vehicle).toBe(true);
  // Day 1 stays as saved; the new days are numbered 2 and 3.
  await expect(page.locator("[data-day-card]")).toHaveCount(3);
  await expect(page.getByText("Day 3", { exact: true }).first()).toBeVisible();
  await ctx.close();
});

test("a trip saved without its request is re-planned from now, not from the clock time it was to leave at", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  await stubApi(page);
  const reqs = await open(
    page,
    { state: "active", current_day: 1, phase: "overnight", next_day: 2, next_depart_at: "2026-10-21T13:00:00Z", projected_soc: 80, position: POSITION },
    { body: { days: [day(1, "2026-10-21T13:00:00Z", "Des Moines", "North Platte", "North Platte"), day(2, "2026-10-22T12:30:00Z", "North Platte", "Denver")], total: TOTAL, from_position: POSITION } },
    DAYS,
    { inputs: { departure_at: "2026-10-20T08:00", departure_local: "2026-10-20T07:00", departure_tz: "America/Denver" } },
  );
  await page.locator("[data-replan]").getByRole("button", { name: "Re-plan from here" }).click();
  await page.locator("[data-replan]").getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(page.locator("[data-replan-note]")).toBeVisible();
  expect(reqs[0].start_at).toBe("2026-10-21T13:00:00Z");
  expect(reqs[0]).not.toHaveProperty("start_local");
  await ctx.close();
});

// Design key hotel_backup: the truck stands at the hotel of day 1, in the morning after the saved departure, and its charger failed.
for (const v of [
  { n: "phone 393px dark", vp: { width: 393, height: 852 }, scheme: "dark" as const },
  { n: "phone 393px light", vp: { width: 393, height: 852 }, scheme: "light" as const },
  { n: "desktop 1440px dark", vp: { width: 1440, height: 900 }, scheme: "dark" as const },
  { n: "desktop 1440px light", vp: { width: 1440, height: 900 }, scheme: "light" as const },
]) {
  test(`the charger here did not work: plans the next day from the backup, on a tap · ${v.n}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: v.vp, colorScheme: v.scheme, timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    await stubApi(page, { designPreview: ["hotel_backup"] });
    const here = { ...POSITION, lat: 41.0, lon: -93.0, soc: 22 };
    const backup = { charger: { name: "Example City, IA - Mill Road - Tesla Supercharger", lat: 41.01, lon: -93.01, distance_m: 1400 }, within_km: 48, needs_soc_pct: 6, reach: "ok" };
    const reqs = await open(
      page,
      { state: "active", current_day: 2, phase: "driving", position: here },
      { body: { days: [{ ...day(1, "2026-10-21T15:00:00Z", "", "North Platte", "North Platte"), start: { latitude: 41.01, longitude: -93.01, label: backup.charger.name } }, day(2, "2026-10-22T12:30:00Z", "North Platte", "Denver")], total: TOTAL } },
      [{ ...DAYS[0], overnight_backup: backup }, { ...DAYS[1], end: { latitude: 41, longitude: -100, label: "North Platte" } }, DAYS[2]],
    );
    const panel = page.locator("[data-replan]");
    await panel.getByRole("button", { name: "The charger here did not work" }).click();
    await expect(panel).toContainText("Rivolt will plan day 2 from Mill Road Supercharger, leaving with 80%.");
    await expect(panel).toContainText("Rivolt can't check whether Mill Road Supercharger is working or free. Drive there and charge first: the plan doesn't count that drive or the time and cost of that charge.");
    expect(reqs).toHaveLength(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include("[data-replan]").analyze()).violations.filter((x) => x.impact === "serious" || x.impact === "critical")).toEqual([]);
    await panel.screenshot({ path: path.join(SHOTS, `hotel-failed-${v.n.replaceAll(" ", "-")}.png`) });
    await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
    await expect(page.locator("[data-replan-note]")).toContainText("Re-planned from day 2: leaving Mill Road Supercharger with 80%.");
    expect(reqs).toHaveLength(1);
    expect(reqs[0].days).toHaveLength(2);
    expect(reqs[0].origin).toEqual({ lat: 41.01, lon: -93.01, label: "Example City, IA - Mill Road - Tesla Supercharger" });
    expect(reqs[0].starting_soc).toBe(80);
    expect(reqs[0]).not.toHaveProperty("origin_from_vehicle");
    await expect(page.locator("[data-day-card]")).toHaveCount(3);
    // The new day says where it starts and what comes first; the night before no longer promises a charge.
    await expect(page.locator("[data-day-card]").nth(1)).toContainText("Mill Road Supercharger → North Platte");
    await expect(page.locator("[data-from-backup]")).toHaveText(/^Drive to Mill Road Supercharger and charge to \d+% first\. This day doesn't count that drive or charge\.$/);
    await expect(page.locator("[data-overnight-failed]")).toHaveText("You said the charger here did not work. Day 2 starts at Mill Road Supercharger.");
    await page.locator("[data-from-backup]").evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: path.join(SHOTS, `hotel-failed-done-${v.n.replaceAll(" ", "-")}.png`) });
    // Saved, the trip still starts where it started: only the days changed.
    const saved: { plan: { request: Body } }[] = [];
    await page.route("**/api/trips/saved/st-md", (r) => {
      saved.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: "st-md", name: "Chicago to Denver", inputs: {}, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-22T00:00:00Z" } });
    });
    const submit = page.locator("form", { has: page.getByRole("button", { name: "Cancel" }) }).locator("button[type=submit]").last();
    // The new days may still be moving the page: tap again until the form is there.
    await expect(async () => {
      if (!(await submit.isVisible())) await page.getByRole("button", { name: "Update saved trip" }).click({ timeout: 1000 });
      await expect(submit).toBeVisible({ timeout: 1000 });
    }).toPass();
    await submit.click();
    await expect.poll(() => saved[0]?.plan.request.days.map((d) => d.vias?.length ?? 0)).toEqual([1, 0, 0]);
    expect(saved[0].plan.request.origin).not.toEqual(reqs[0].origin);
    await ctx.close();
  });
}

test("the evening at the hotel: the backup half a mile away, and the next morning from there", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  await stubApi(page, { designPreview: ["hotel_backup"] });
  const leave = new Date(e2eNow() + 11 * 3_600_000).toISOString();
  const charger = { name: "Example City, IA - Mill Road - Tesla Supercharger", lat: 41.007, lon: -93.0, distance_m: 800 };
  const trip = [
    { ...DAYS[0], overnight_backup: { charger, within_km: 48, needs_soc_pct: 6, reach: "ok" } },
    { ...DAYS[1], depart_at: leave, arrive_at: leave, end: { latitude: 41, longitude: -100, label: "North Platte" } },
    DAYS[2],
  ];
  const reqs = await open(
    page,
    { state: "active", current_day: 1, next_day: 2, next_depart_at: leave, projected_soc: 80, phase: "overnight", position: { ...POSITION, lat: 41, lon: -93, soc: 22 } },
    { body: { days: [{ ...trip[1], index: 1, start: { latitude: charger.lat, longitude: charger.lon, label: charger.name } }, { ...DAYS[2], index: 2 }], total: TOTAL } },
    trip,
  );
  const panel = page.locator("[data-replan]");
  await expect(panel).toContainText("You're parked for the night; day 2 of 3 is next.");
  await panel.getByRole("button", { name: "The charger here did not work" }).click();
  await expect(panel).toContainText("Rivolt will plan day 2 from Mill Road Supercharger, leaving with 80%.");
  await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(page.locator("[data-from-backup]")).toContainText("Drive to Mill Road Supercharger and charge to 80% first.");
  expect(reqs).toHaveLength(1);
  expect(reqs[0]).toMatchObject({ origin: { lat: charger.lat, lon: charger.lon }, starting_soc: 80, start_at: leave });
  expect(reqs[0]).not.toHaveProperty("origin_from_vehicle");
  // Answered: the question is not asked again.
  await expect(panel.getByRole("button", { name: "Re-plan from here" })).toBeVisible();
  await expect(panel.getByRole("button", { name: "The charger here did not work" })).toHaveCount(0);
  await ctx.close();
});

test("no recent reading: the button is off with the reason, and a refusal shows the server's words", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page);
  await open(page, { state: "active", current_day: 1, phase: "driving", position: null });
  const panel = page.locator("[data-replan]");
  await expect(panel.getByRole("button", { name: "Re-plan from here" })).toBeDisabled();
  await expect(panel).toContainText("Your truck's position isn't available right now.");
  await expect(panel).toContainText("Try again once it's awake.");
  await ctx.close();

  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page2 = await ctx2.newPage();
  await stubApi(page2);
  await open(page2, { state: "active", current_day: 1, phase: "driving", position: POSITION }, { status: 409, body: { error: "Your truck's position isn't available right now. Try again once it's awake.", class: "no_position" } });
  await page2.locator("[data-replan]").getByRole("button", { name: "Re-plan from here" }).click();
  await page2.locator("[data-replan]").getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(page2.getByRole("alert")).toContainText("Your truck's position isn't available right now.");
  await ctx2.close();
});

test("the truck list slow, then failing: the panel says so, and Try again brings the re-plan back", async ({ page }) => {
  await stubApi(page);
  await open(page, { state: "active", current_day: 1, phase: "driving", position: POSITION });
  let up = false;
  await page.route("**/api/vehicles/owned", (r) => (up ? r.fallback() : r.fulfill({ status: 500, json: { error: "down" } })));
  await page.reload();
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Chicago to Denver/ }).click();
  const panel = page.locator("[data-replan]");
  await expect(panel.getByRole("status")).toHaveText("Loading your truck…");
  await expect(panel.getByRole("button", { name: "Re-plan from here" })).toBeDisabled();
  await expect(panel.getByRole("alert")).toContainText("Your trucks couldn't be loaded", { timeout: 20_000 }); // after the page's own retries
  up = true;
  await panel.getByRole("button", { name: "Try again" }).click();
  await expect(panel.getByRole("button", { name: "Re-plan from here" })).toBeEnabled();
});

test("a trip that is not under way has no re-plan", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page);
  await open(page, { state: "before", current_day: null, position: POSITION });
  await expect(page.locator("[data-day-card]")).toHaveCount(3);
  await expect(page.locator("[data-replan]")).toHaveCount(0);
  await ctx.close();
});
