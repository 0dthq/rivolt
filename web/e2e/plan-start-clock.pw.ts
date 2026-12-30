import fs from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { quiet } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

// "Leave at 8:00" is 8:00 where the trip starts, and a night's leave time is the hotel's. The form says so only where the clock is not the
// viewer's. A trip saved before that keeps the moment it always meant. The viewer is in Chicago, on Tuesday November 17, 2026 at 12:42.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const DENVER = pt("Denver", 39.74, -104.99);
const CHICAGO = pt("Chicago", 41.88, -87.63);
const VEGAS = pt("Las Vegas Inn", 36.17, -115.14);
const ZONES: Record<string, string> = { "-104.99": "America/Denver", "-87.63": "America/Chicago", "-115.14": "America/Los_Angeles" };

type Saved = Record<string, unknown>;
// A plan saved before plans named their start's zone.
const OLDER_PLAN = { ...DEMO_PLAN, Routes: [{ ...DEMO_PLAN.Routes[0], Waypoints: DEMO_PLAN.Routes[0].Waypoints.map((w, i) => (i ? w : { ...w, DepartureTimeUTC: "2026-11-18T15:00:00Z" })) }] };
async function open(browser: Browser, inputs: Saved, { width = 393, scheme = "dark", keys = ["plan_v2"], zones = true, viewer = "America/Chicago", now = "2026-11-17T18:42:00Z", savedPlan = false, ai = false }: { width?: number; scheme?: "light" | "dark"; keys?: string[]; zones?: boolean | Promise<void>; viewer?: string; now?: string; savedPlan?: boolean; ai?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 852 }, colorScheme: scheme, timezoneId: viewer });
  const page = await ctx.newPage();
  const plans: Saved[] = [];
  const saves: { inputs: Saved }[] = [];
  await stubApi(page, { designPreview: keys });
  await page.clock.setFixedTime(new Date(now));
  await page.route("**/api/trips/zones", async (r) => {
    if (typeof zones === "object") await zones; // the answer comes when the test says
    return zones ? r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: { lon: number }[] }).points.map((p) => ZONES[String(p.lon)] ?? "") } }) : r.fulfill({ status: 503, json: { error: "x" } });
  });
  await page.route("**/api/trips/saved", (r) => {
    if (r.request().method() === "POST") {
      saves.push(r.request().postDataJSON());
      return r.fulfill({ json: { id: "st-new", ...r.request().postDataJSON(), created_at: "2026-11-17T00:00:00Z", updated_at: "2026-11-17T00:00:00Z" } });
    }
    return r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: DENVER, destination: CHICAGO, extra_stops: [], overnight_flags: [], departure_at: "", ...inputs }, ...(savedPlan ? { plan: OLDER_PLAN } : {}) }] });
  });
  await page.route("**/api/trips/plan", (r) => {
    const req = r.request().postDataJSON() as Saved;
    plans.push(req);
    // As the server reads it: the wall-clock time where the trip starts wins over the moment.
    const denver = (req.waypoints as { longitude: number }[])[0].longitude === DENVER.lon;
    const start_tz = denver ? "America/Denver" : "America/Chicago";
    const depart_at = req.depart_local ? new Date(`${req.depart_local}:00${denver ? "-07:00" : "-06:00"}`).toISOString() : req.depart_at;
    const [first, ...rest] = DEMO_PLAN.Routes[0].Waypoints;
    return r.fulfill({ json: { ...DEMO_PLAN, start_tz, depart_at, destination_tz: "America/Chicago", Routes: [{ ...DEMO_PLAN.Routes[0], Waypoints: [{ ...first, DepartureTimeUTC: "2026-11-18T15:00:00Z" }, ...rest] }] } });
  });
  if (ai) await page.route("**/api/config", (r) => r.fulfill({ json: { features: { trip_planner_enabled: true, signup_enabled: true }, ai: { enabled: true }, tiles: { url: "/api/maps/tiles/us.pmtiles", chargers_url: "/api/maps/tiles/chargers.pmtiles" }, valhalla: { path: "/api/maps/valhalla" }, impersonation: { disabled: true } } }));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Way back/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  // A time picked before the start's zone is known is read on the viewer's clock: wait for the answer, unless the test holds or refuses it.
  if (zones === true) await quiet(page);
  return { page, plans, saves };
}
const whose = (page: Page) => page.locator("[data-plan-when-clock]");
// A phone folds the form away once there is a plan. Its Edit is tapped again until the form is open: a tap can miss while the page scrolls to the map.
const swap = async (page: Page) => {
  const button = page.getByRole("button", { name: /swap/i });
  await expect(async () => {
    if (await button.isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 });
    await expect(button).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  // The press can miss as well while the page scrolls: pressed again only when the form still has the old way.
  // Only the two places count: the line also holds the clock and Edit or Done, which change with no swap.
  const ends = async () => (await page.locator("[data-plan-edit]").textContent())!.split("·")[0].replace(/(Edit|Done)$/, "").trim();
  const was = await ends();
  await expect(async () => {
    if ((await ends()) === was) await button.click({ timeout: 1000 });
    await expect.poll(ends, { timeout: 1000 }).not.toBe(was);
  }).toPass({ timeout: 15000 });
};
const plan = (page: Page) => page.getByRole("button", { name: /^(Plan (trip|\d+-day trip)|Update plan)$/ }).click();

for (const look of [{ keys: ["plan_v2"] }, { keys: ["plan_v2"], scheme: "light" as const }, { keys: [], width: 1280 }]) {
  test(`a preset is on the start's clock and says so, ${look.scheme ?? "dark"}${look.keys.length ? " · iphone" : ", plan_v2 off"}`, async ({ browser }) => {
    const { page, plans } = await open(browser, {}, look);
    await expect(whose(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Tomorrow 8am" }).click();
    await expect(whose(page)).toHaveText("start's time (MST)");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: path.join(SHOTS, `plan-start-clock-${look.scheme ?? "dark"}-${look.keys.length ? "phone" : "classic"}.png`) });
    await plan(page);
    await expect.poll(() => plans.length).toBe(1);
    expect(plans[0]).toMatchObject({ depart_local: "2026-11-18T08:00", depart_at: "2026-11-18T15:00:00.000Z" });
    await expect(page.locator("[data-plan-timeline] li").first()).toContainText("8:00 AM MST depart");
    await page.context().close();
  });
}

test("\"+1h\" is an hour from now wherever the trip starts, and follows a new start · iphone", async ({ browser }) => {
  const { page, plans } = await open(browser, {});
  await page.getByRole("button", { name: "+1h", exact: true }).click(); // 12:42 in Denver
  await page.getByRole("button", { name: /swap/i }).click(); // now from Chicago: 13:42
  await expect(whose(page)).toHaveCount(0);
  await quiet(page); // the new start's zone has arrived
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0]).toMatchObject({ depart_local: "2026-11-17T13:42", depart_at: "2026-11-17T19:42:00.000Z" });
  await page.context().close();
});

test("a trip saved without the start's clock keeps its moment until a time is picked · iphone", async ({ browser }) => {
  const { page, plans } = await open(browser, { departure_at: "2026-11-18T08:00" });
  await expect(whose(page)).toHaveText("your time (CST)");
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0].depart_at).toBe("2026-11-18T14:00:00.000Z");
  expect(plans[0]).not.toHaveProperty("depart_local");
  await expect(page.locator("[data-plan-timeline] li").first()).toContainText("7:00 AM MST depart");
  await page.context().close();
});

test("a trip saved with it opens on it, with no lookup · iphone", async ({ browser }) => {
  const { page, plans } = await open(browser, { departure_at: "2026-11-18T09:00", departure_local: "2026-11-18T08:00", departure_tz: "America/Denver" }, { zones: false });
  await expect(whose(page)).toHaveText("start's time (MST)");
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0]).toMatchObject({ depart_local: "2026-11-18T08:00", depart_at: "2026-11-18T15:00:00.000Z" });
  await page.context().close();
});

test("when the zone is not known, the server still gets the time as picked · iphone", async ({ browser }) => {
  const { page, plans } = await open(browser, {}, { zones: false });
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await expect(whose(page)).toHaveCount(0);
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0].depart_local).toBe("2026-11-18T08:00");
  // The plan's own start says the clock from here on.
  await expect(page.locator("[data-plan-timeline] li").first()).toContainText("8:00 AM MST depart");
  await page.context().close();
});

test("\"+1h\" is an hour from now also when the zone is not known, and a save then names the plan's moment · iphone", async ({ browser }) => {
  const { page, plans, saves } = await open(browser, {}, { zones: false });
  await page.getByRole("button", { name: "+1h", exact: true }).click();
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0].depart_at).toBe("2026-11-17T19:42:00.000Z");
  expect(plans[0]).not.toHaveProperty("depart_local");
  // The plan named its start's zone: the form is on that clock now, at the same moment.
  await expect(whose(page)).toHaveText("start's time (MST)");
  await page.getByRole("tab", { name: "Saved" }).click();
  // The field takes the open trip's name just after it is drawn: a name typed before that is written over.
  await expect(page.getByPlaceholder(/^(Update|Save current)/)).toHaveValue("Way back");
  await page.getByPlaceholder(/^(Update|Save current)/).fill("West");
  await page.getByRole("button", { name: /^(Save|Update|Save as new)$/ }).first().click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].inputs).toMatchObject({ departure_at: "2026-11-17T13:42", departure_local: "2026-11-17T12:42", departure_tz: "America/Denver" });
  await page.context().close();
});

for (const preset of ["+1h", "Tomorrow 8am"]) {
  test(`another start picked after planning does not move the plan on screen, ${preset} · iphone`, async ({ browser }) => {
    const { page, plans } = await open(browser, {});
    await page.getByRole("button", { name: preset, exact: true }).click();
    await plan(page);
    const first = page.locator("[data-plan-timeline] li").first();
    await expect(first).toContainText(/[AP]M MST depart/);
    const before = (await first.textContent())!.match(/\d+:\d+ [AP]M MST depart/)![0];
    await swap(page);
    await expect(whose(page)).toHaveCount(0);
    // On a phone the form covers the plan while it is open, so read what the plan holds, not what is in view.
    await expect(first).toContainText(before);
    expect(plans).toHaveLength(1);
    await page.context().close();
  });
}

// Half past midnight in Chicago is half past eleven the evening before in Denver: a quick time's day is another one on the other clock. A zone
// that is only known once Plan was pressed (the lookup failed, or answers late) must leave the day as shown: that is the day planned and saved.
const MIDNIGHT = "2026-11-18T06:30:00Z";
for (const way of [
  { from: "Denver", viewer: "America/Chicago", ends: { origin: DENVER, destination: CHICAGO }, mark: "start's time (MST)", tomorrow: "2026-11-19", next: "2026-11-18" },
  { from: "Chicago", viewer: "America/Denver", ends: { origin: CHICAGO, destination: DENVER }, mark: "start's time (CST)", tomorrow: "2026-11-18", next: "2026-11-17" },
]) for (const late of [false, true]) for (const typed of [false, true]) {
  test(`around midnight from ${way.from}, ${typed ? "a time with no date" : "Tomorrow 8am"}, ${late ? "late" : "failed"} lookup: the day shown is the day planned and saved · iphone`, async ({ browser }) => {
    let answer = () => {};
    const { page, plans, saves } = await open(browser, way.ends, { viewer: way.viewer, now: MIDNIGHT, zones: late && new Promise<void>((ok) => { answer = ok; }) });
    const exact = page.locator("[data-plan-when-exact]");
    if (typed) {
      const time = exact.locator(":scope > div").nth(1).getByRole("button").first();
      await time.click();
      for (const [list, v] of [["Hour", "23"], ["Min", "45"]]) await page.getByRole("group", { name: list }).getByRole("button", { name: v, exact: true }).click();
      await time.click(); // the list closes, off the Plan button
    } else await page.getByRole("button", { name: "Tomorrow 8am" }).click();
    const wall = typed ? `${way.next}T23:45` : `${way.tomorrow}T08:00`;
    // The form folds away on a phone once there is a plan: what it holds is read, in view or not.
    const date = exact.locator(":scope > div").first().locator("button").first();
    const shown = (await date.textContent())!;
    expect(shown).toMatch(new RegExp(`\\b${Number(wall.slice(8, 10))}\\b`));
    await plan(page);
    await expect.poll(() => plans.length).toBe(1);
    expect(plans[0].depart_local).toBe(wall);
    answer();
    await expect(whose(page)).toHaveText(way.mark); // the zone is known now
    await expect(date).toHaveText(shown);
    // The tap can miss while the page scrolls to the map with the new plan.
    const savedTab = page.getByRole("tab", { name: "Saved" });
    await expect(async () => {
      await savedTab.click();
      await expect(savedTab).toHaveAttribute("aria-selected", "true", { timeout: 1000 });
    }).toPass({ timeout: 15000 });
    // The field takes the open trip's name just after it is drawn: a name typed before that is written over.
    await expect(page.getByPlaceholder(/^(Update|Save current)/)).toHaveValue("Way back");
    await page.getByPlaceholder(/^(Update|Save current)/).fill("West");
    await page.getByRole("button", { name: /^(Save|Update|Save as new)$/ }).first().click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0].inputs).toMatchObject({ departure_local: wall, departure_tz: way.from === "Denver" ? "America/Denver" : "America/Chicago" });
    await page.context().close();
  });
}

test("the demo never asks for a zone: it answers no such request", async ({ page }) => {
  await stubApi(page, { demo: true, signedIn: false });
  const asked: string[] = [];
  page.on("request", (r) => void (/\/api\/trips\/zones/.test(r.url()) && asked.push(r.url())));
  await page.goto("/demo/trips/plan");
  await page.getByTestId("demo-presets").getByRole("button").first().click();
  await expect(page.getByText(/Sample plan/).first()).toBeVisible();
  expect(asked).toEqual([]);
});

test("a night's leave time says it is the hotel's only on another clock · iphone", async ({ browser }) => {
  const night = (stop: typeof VEGAS) => ({ extra_stops: [stop], overnight_flags: [true], overnight_settings: [{ lat: stop.lat, lon: stop.lon, until: "07:30", l2_kw: 7, max_soc_pct: 80 }] });
  const away = await open(browser, night(VEGAS));
  await expect(away.page.locator("[data-overnight-stop]")).toContainText("hotel time (PST)");
  await away.page.locator("[data-overnight-stop]").scrollIntoViewIfNeeded();
  await away.page.screenshot({ path: path.join(SHOTS, "plan-start-clock-night.png") });
  await away.page.context().close();
  const home = await open(browser, night(CHICAGO));
  await expect(home.page.locator("[data-overnight-stop]")).toContainText("Leave next morning at");
  await expect(home.page.locator("[data-overnight-stop]")).not.toContainText("hotel time");
  await home.page.context().close();
});

test("a trip of two days sends the start's clock and keeps the moment for a re-plan · iphone", async ({ browser }) => {
  const { page, saves } = await open(browser, { extra_stops: [VEGAS], overnight_flags: [true], overnight_settings: [{ lat: VEGAS.lat, lon: VEGAS.lon, until: "07:30", l2_kw: 7, max_soc_pct: 80 }] });
  const sent: Saved[] = [];
  const day = (index: number, depart_at: string, start_tz: string, end_tz: string) => ({
    index, plan: DEMO_PLAN, depart_at, arrive_at: "2026-11-19T01:00:00Z", start_tz, end_tz, start: DENVER, end: VEGAS, departure_soc: 80, arrival_soc: 24, destination_reached: true, soc_below_limit: false,
    ...(index === 1 ? { overnight: { name: VEGAS.label, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  });
  await page.route("**/api/trips/plan-multiday", (r) => {
    sent.push(r.request().postDataJSON() as Saved);
    return r.fulfill({ json: { days: [day(1, "2026-11-18T15:00:00Z", "America/Denver", "America/Los_Angeles"), day(2, "2026-11-19T15:30:00Z", "America/Los_Angeles", "America/Chicago")], total: { distance_meters: 1, drive_duration_sec: 1, charging_duration_sec: 1 }, tz: "America/Chicago" } });
  });
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await plan(page);
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]).toMatchObject({ start_local: "2026-11-18T08:00", start_at: "2026-11-18T15:00:00.000Z" });
  await expect(page.locator("[data-day-card]").first()).toContainText("Depart 8:00 AM MST");
  await page.getByRole("tab", { name: "Saved" }).click();
  // The field takes the open trip's name just after it is drawn: a name typed before that is written over.
  await expect(page.getByPlaceholder(/^(Update|Save current)/)).toHaveValue("Way back");
  await page.getByPlaceholder(/^(Update|Save current)/).fill("West");
  await page.getByRole("button", { name: /^(Save|Update|Save as new)$/ }).first().click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].inputs).toMatchObject({ departure_at: "2026-11-18T09:00", departure_local: "2026-11-18T08:00", departure_tz: "America/Denver" });
  const kept = (saves[0] as unknown as { plan: { request: Saved } }).plan.request;
  expect(kept.start_at).toBe("2026-11-18T15:00:00Z");
  expect(kept).not.toHaveProperty("start_local");
  // Swapped, the plan on screen still names the trip it is for.
  await page.getByRole("tab", { name: "Planner" }).click();
  await expect(page.getByText("2-day trip: Denver → Chicago")).toHaveCount(1);
  await swap(page);
  await expect(page.locator("[data-plan-edit]")).toContainText("Chicago → Denver");
  await expect(page.getByText("2-day trip: Denver → Chicago")).toHaveCount(1);
  await page.context().close();
});

test("another start picked after a plan works a time with no date out again: never one that has passed · iphone", async ({ browser }) => {
  const { page, plans } = await open(browser, {}, { now: MIDNIGHT });
  const time = page.locator("[data-plan-when-exact] > div").nth(1).getByRole("button").first();
  await time.click();
  for (const [list, v] of [["Hour", "23"], ["Min", "45"]]) await page.getByRole("group", { name: list }).getByRole("button", { name: v, exact: true }).click();
  await time.click();
  await plan(page);
  await expect.poll(() => plans.length).toBe(1);
  expect(plans[0].depart_local).toBe("2026-11-17T23:45"); // 11:30 PM in Denver
  await expect(page.locator("[data-plan-timeline] li").first()).toContainText("depart");
  await swap(page);
  await expect(whose(page)).toHaveCount(0);
  await plan(page);
  await expect.poll(() => plans.length).toBe(2);
  expect(plans[1].depart_at).toBe("2026-11-19T05:45:00.000Z"); // half past midnight in Chicago: 11:45 PM is tonight's
  await page.context().close();
});

const stops = (page: Page) => page.locator("[data-plan-timeline] li");
for (const [what, saved, first] of [
  ["plan", null, /Denver.*8:00 AM MST depart/],
  ["saved plan opened again", { departure_at: "2026-11-18T09:00" }, /Denver.*9:00 AM depart/],
  ["saved plan that only the trip has a zone for", { departure_at: "2026-11-18T09:00", departure_local: "2026-11-18T08:00", departure_tz: "America/Denver" }, /Denver.*8:00 AM MST depart/],
] as const) {
  test(`a ${what} keeps its own names after a swap, until there is a new one · iphone`, async ({ browser }) => {
    const { page, plans } = await open(browser, saved ?? {}, { savedPlan: !!saved });
    if (!saved) {
      await page.getByRole("button", { name: "Tomorrow 8am" }).click();
      await plan(page);
    }
    await expect(stops(page).first()).toContainText(first);
    await expect(stops(page).last()).toContainText("Chicago");
    const before = await stops(page).first().textContent();
    await swap(page);
    await expect(page.locator("[data-plan-edit]")).toContainText("Chicago → Denver"); // the form has the new way
    await expect(stops(page).first()).toHaveText(before!);
    await expect(stops(page).last()).toContainText("Chicago");
    await plan(page);
    await expect.poll(() => plans.length).toBe(saved ? 1 : 2);
    await expect(stops(page).first()).toContainText(/Chicago.*AM (CST )?depart/);
    await expect(stops(page).last()).toContainText("Denver");
    await page.context().close();
  });
}

test("AI advice after a swap is asked for the plan on screen: its own ends and departure · iphone", async ({ browser }) => {
  const { page } = await open(browser, {}, { ai: true });
  const asked: Saved[] = [];
  await page.route("**/api/trips/plan/advice", (r) => {
    asked.push(r.request().postDataJSON() as Saved);
    return r.fulfill({ status: 503, json: { error: "x" } });
  });
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await plan(page);
  await expect(stops(page).first()).toContainText("Denver");
  await swap(page);
  await page.getByRole("button", { name: "Get AI advice" }).evaluate((b) => (b as HTMLElement).click()); // under the open form on a phone
  await expect.poll(() => asked.length).toBe(1);
  expect(asked[0]).toMatchObject({ origin: "Denver", destination: "Chicago" });
  expect(Date.parse(asked[0].departure_datetime as string)).toBe(Date.parse("2026-11-18T15:00:00Z")); // 8:00 in Denver
  await page.context().close();
});
