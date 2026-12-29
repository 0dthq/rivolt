import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// Save plans a changed trip first (plan-save-changed.pw.ts). Here: a plan that comes back in part, another trip opened while Save is still
// planning, and a night added since. A saved trip must never end up with days missing, no plan, or another trip's places.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const DENVER = pt("Denver", 39.74, -104.99), CHICAGO = pt("Chicago", 41.88, -87.63), OMAHA = pt("Omaha", 41.26, -95.94), BOSTON = pt("Boston", 42.36, -71.06), MIAMI = pt("Miami", 25.76, -80.19);
const T = "2026-10-17T00:00:00Z";
const dayOf = (index: number, tag: string) => ({ index, tag, plan: DEMO_PLAN, depart_at: "2026-11-17T15:00:00Z", arrive_at: "2026-11-17T21:00:00Z", start: { latitude: 40, longitude: -100, label: "S" }, end: { latitude: 41, longitude: -95, label: "E" }, departure_soc: 90, arrival_soc: 24, destination_reached: true, soc_below_limit: false, ...(index === 1 ? { overnight: { name: "Omaha", parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}), costs: DEMO_PLAN.costs });
const total = { drive_duration_sec: 43200, charging_duration_sec: 0, distance_meters: 960000 };
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function open(page: Page, trips: J[], o: { multi?: J; single?: J; hold?: Promise<void>; holdSave?: Promise<void> } = {}, before?: (p: Page) => Promise<void>) {
  await page.setViewportSize({ width: 1280, height: 900 });
  const seen = { order: [] as string[], saves: [] as { url: string; method: string; body: J }[], plans: [] as J[], o };
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as J).points.map(() => "America/Chicago") } }));
  await page.route("**/api/geocode*", (r) => r.fulfill({ json: [{ name: "Omaha", admin1: "US", country: "", latitude: OMAHA.lat, longitude: OMAHA.lon }] }));
  await page.route(/\/api\/trips\/saved(\/st-[a-z]+)?$/, async (r) => {
    const m = r.request().method();
    if (m === "GET") return r.fulfill({ json: trips });
    const id = /st-[a-z]+$/.exec(r.request().url())?.[0];
    if (m === "DELETE") { trips.splice(trips.findIndex((t) => t.id === id), 1); return r.fulfill({ status: 204 }); }
    const body = r.request().postDataJSON() as J;
    if (seen.saves.length === 0 && o.holdSave) await o.holdSave;
    seen.order.push("save"); seen.saves.push({ url: r.request().url().replace(/.*\/api/, ""), method: m, body });
    const t = trips.find((x) => x.id === id); if (t) Object.assign(t, body);
    return r.fulfill({ json: { ...(t ?? { id: "st-new", created_at: T, updated_at: T }), ...body } });
  });
  await page.route("**/api/trips/plan", async (r) => {
    seen.order.push("plan"); seen.plans.push(r.request().postDataJSON());
    if (o.hold) await o.hold;
    const w = (r.request().postDataJSON() as J).waypoints[0];
    return r.fulfill({ json: o.single ?? { ...DEMO_PLAN, made_for: String(w.longitude) } });
  });
  await page.route("**/api/trips/plan-multiday", async (r) => {
    seen.order.push("plan-multi"); seen.plans.push(r.request().postDataJSON());
    if (o.hold) await o.hold;
    return r.fulfill({ json: o.multi ?? { days: [dayOf(1, "new"), dayOf(2, "new")], total } });
  });
  await before?.(page);
  await page.goto("/trips/plan");
  return seen;
}
const openTrip = async (page: Page, name: RegExp) => {
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name }).first().click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it
};
const swap = async (page: Page) => {
  const b = page.getByRole("button", { name: /swap/i });
  await expect(async () => { if (await b.isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 }); await expect(b).toBeVisible({ timeout: 1000 }); }).toPass();
  await b.click();
};
const update = async (page: Page) => {
  await page.getByRole("button", { name: "Update saved trip" }).click();
  await page.locator("[data-save-trip]").getByRole("button", { name: "Update" }).click();
};
const single = (id: string, name: string, a: J, b: J, x: J = {}) => ({ id, name, created_at: T, updated_at: T, inputs: { origin: a, destination: b, extra_stops: [], overnight_flags: [], departure_at: "", ...x }, plan: { ...DEMO_PLAN, made_for: name } });
const night = (id: string, name: string, a: J, b: J) => ({ id, name, created_at: T, updated_at: T, inputs: { origin: a, destination: b, extra_stops: [OMAHA], overnight_flags: [true], departure_at: "" }, plan: { kind: "multiday", request: { origin: a, tag: name }, days: [dayOf(1, name), dayOf(2, name)], total } });

const bar = (page: Page) => page.locator("[data-save-trip]");
const gate = () => {
  let go = () => {};
  const hold = new Promise<void>((r) => (go = r));
  return { hold, go: () => go() };
};

const none = { drive_duration_sec: 0, charging_duration_sec: 0, distance_meters: 0 };
for (const [what, multi, says] of [
  ["its second day fails", { days: [dayOf(1, "new")], total, failed_day: 2, error: "day 2 could not be planned", error_reason: "No charger in range." }, "Day 2 couldn't be planned: No charger in range."],
  ["its first day fails", { days: [], total: none, failed_day: 1, error: "day 1 could not be planned", error_class: "rate_limited" }, "Day 1 couldn't be planned: Rivian's planner didn't return a route."],
  ["the truck doesn't get through the first day", { days: [{ ...dayOf(1, "new"), destination_reached: false }], total, failed_day: 2, error: "Day 1 doesn't get there" }, "Day 1 doesn't get there."],
] as const)
  test(`a trip by days is not saved when ${what}, and Save tries again · @webkit`, async ({ page }) => {
    const seen = await open(page, [night("st-a", "Way back", DENVER, CHICAGO)], { multi });
    await openTrip(page, /Way back/);
    await swap(page);
    await update(page);
    await expect(bar(page).getByRole("alert")).toHaveText(`“Way back” wasn't saved: the trip couldn't be planned. ${says}`);
    expect(seen.order).toEqual(["plan-multi"]);
    seen.o.multi = undefined; // it can be planned now
    await update(page);
    await expect(bar(page)).toContainText("Saved as");
    await expect(bar(page).getByRole("alert")).toHaveCount(0);
    expect(seen.order).toEqual(["plan-multi", "plan-multi", "save"]);
    expect(seen.saves[0].body.plan.days).toHaveLength(2);
    expect(seen.saves[0].body.plan.request.origin.label).toBe("Chicago");
  });

test("a trip by days that ends short of the destination has all its days and is saved · @webkit", async ({ page }) => {
  const seen = await open(page, [night("st-a", "Way back", DENVER, CHICAGO)], { multi: { days: [dayOf(1, "new"), { ...dayOf(2, "new"), destination_reached: false }], total, failed_day: 2, error: "Day 2 doesn't get there" } });
  await openTrip(page, /Way back/);
  await swap(page);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan-multi", "save"]);
  expect(seen.saves[0].body.plan.days).toHaveLength(2);
});

test("an unchanged trip by days is saved straight away, with its own days and request · @webkit", async ({ page }) => {
  const seen = await open(page, [night("st-a", "Way back", DENVER, CHICAGO)]);
  await openTrip(page, /Way back/);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.plan).toMatchObject({ request: { tag: "Way back" }, days: [{ tag: "Way back" }, { tag: "Way back" }] });
});

test("an answer without a route is not saved · @webkit", async ({ page }) => {
  const seen = await open(page, [single("st-a", "Way back", DENVER, CHICAGO)], { single: { ...DEMO_PLAN, Routes: [] } });
  await openTrip(page, /Way back/);
  await swap(page);
  await update(page);
  await expect(bar(page).getByRole("alert")).toHaveText("“Way back” wasn't saved: the trip couldn't be planned. Rivian's planner didn't return a route.");
  expect(seen.saves).toHaveLength(0);
});

for (const kind of ["one day", "by days"] as const) {
  const make = kind === "one day" ? single : night;
  test(`another trip opened while Save plans stays itself, ${kind} · @webkit`, async ({ page }) => {
    const { hold, go } = gate();
    const seen = await open(page, [make("st-a", "Alpha", DENVER, CHICAGO), make("st-b", "Bravo", BOSTON, MIAMI)], { hold });
    await openTrip(page, /Alpha/);
    await swap(page);
    await update(page);
    await expect.poll(() => seen.plans.length).toBe(1);
    await openTrip(page, /Bravo/);
    go();
    await expect(bar(page)).toContainText("“Alpha” was saved.");
    expect(seen.saves[0]).toMatchObject({ url: "/trips/saved/st-a", body: { name: "Alpha", inputs: { origin: { label: "Chicago" } } } });
    if (kind === "by days") expect(seen.saves[0].body.plan.request.origin.label).toBe("Chicago");
    await update(page);
    await expect.poll(() => seen.saves.length).toBe(2);
    expect(seen.order.filter((x) => x !== "save")).toHaveLength(1); // Bravo is unchanged: not planned
    expect(seen.saves[1]).toMatchObject({ url: "/trips/saved/st-b", body: { name: "Bravo", inputs: { origin: { label: "Boston" }, destination: { label: "Miami" } } } });
    expect(kind === "by days" ? seen.saves[1].body.plan.request.tag : seen.saves[1].body.plan.made_for).toBe("Bravo");
  });

  test(`a plan that comes in after another trip was opened leaves that trip alone, ${kind} · @webkit`, async ({ page }) => {
    const { hold, go } = gate();
    const seen = await open(page, [make("st-a", "Alpha", DENVER, CHICAGO), make("st-b", "Bravo", BOSTON, MIAMI)], { hold });
    await openTrip(page, /Alpha/);
    await swap(page);
    await page.locator("[data-plan-submit] button[type=submit]").click();
    await expect.poll(() => seen.plans.length).toBe(1);
    await openTrip(page, /Bravo/);
    const answered = page.waitForResponse(/trips\/plan/);
    go();
    await answered;
    await update(page);
    await expect.poll(() => seen.saves.length).toBe(1);
    expect(seen.order).toHaveLength(2);
    expect(kind === "by days" ? seen.saves[0].body.plan.request.tag : seen.saves[0].body.plan.made_for).toBe("Bravo");
  });
}

test("a save that fails after another trip was opened names its own trip, and is gone with the next one · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [night("st-a", "Alpha", DENVER, CHICAGO), night("st-b", "Bravo", BOSTON, MIAMI)], { hold, multi: { days: [], total: none, failed_day: 1, error: "x", error_class: "rate_limited" } });
  await openTrip(page, /Alpha/);
  await swap(page);
  await update(page);
  await expect.poll(() => seen.plans.length).toBe(1);
  await openTrip(page, /Bravo/);
  go();
  await expect(bar(page).getByRole("alert")).toContainText("“Alpha” wasn't saved");
  await openTrip(page, /Bravo/);
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).getByRole("alert")).toHaveCount(0);
  expect(seen.saves).toHaveLength(0);
});

test("Re-plan now after a night was added plans by days, and Save keeps that plan · @webkit", async ({ page }) => {
  const seen = await open(page, [single("st-a", "Way back", DENVER, CHICAGO)]);
  await openTrip(page, /Way back/);
  const add = page.getByRole("button", { name: /Add (an overnight|a night)/ });
  await expect(async () => {
    if (await add.isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 });
    await expect(add).toBeVisible({ timeout: 1000 });
  }).toPass();
  await add.click();
  await page.getByPlaceholder("Search city or place…").fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect(bar(page)).toBeVisible();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan-multi", "save"]);
  expect(seen.saves[0].body).toMatchObject({ inputs: { overnight_flags: [true] }, plan: { kind: "multiday" } });
});

test("changed while Save plans: the places of the press go with their plan, and the change is planned by the next Save · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO)], { hold });
  await openTrip(page, /Alpha/);
  await swap(page);
  await page.getByRole("button", { name: "Update saved trip" }).click();
  await bar(page).getByRole("button", { name: "Update" }).dblclick();
  await expect.poll(() => seen.order).toEqual(["plan"]);
  await swap(page);
  go();
  await expect(bar(page)).toContainText("Saved as");
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan", "save", "plan", "save"]);
  expect(seen.saves.map((s) => [s.body.inputs.origin.label, s.body.plan.made_for])).toEqual([["Chicago", String(CHICAGO.lon)], ["Denver", String(DENVER.lon)]]);
});

test("another trip opened while the save itself is on its way: the Saved tab then updates that trip · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO), single("st-b", "Bravo", BOSTON, MIAMI)], { holdSave: hold });
  await openTrip(page, /Alpha/);
  await update(page);
  await openTrip(page, /Bravo/);
  go();
  await expect(bar(page)).toContainText("“Alpha” was saved.");
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await expect(page.getByPlaceholder(/^(Update|Save current)/)).toHaveValue("Bravo");
  await page.getByRole("button", { name: "Update", exact: true }).last().click();
  await expect.poll(() => seen.saves.map((s) => [s.url, s.body.name, s.body.inputs.origin.label])).toEqual([["/trips/saved/st-a", "Alpha", "Denver"], ["/trips/saved/st-b", "Bravo", "Boston"]]);
});

test("a trip that names no settings, as the app saves it, is planned with those of a new trip and not of the trip before it · @webkit", async ({ page }) => {
  const bravo = { ...night("st-b", "Bravo", BOSTON, MIAMI), inputs: { origin: BOSTON, destination: MIAMI, extra_stops: [OMAHA], overnight_flags: [true] } };
  const alpha = night("st-a", "Alpha", DENVER, CHICAGO);
  Object.assign(alpha.inputs, { drive_mode: "DISTANCE", has_adapter: true, target_soc: "35", starting_soc: "88", departure_at: "2026-12-30T08:00", max_overnight_soc_pct: 95, overnight_l2_kw: 11, overnight_departure_local: "05:30", route_preferences: { avoid_tolls: true, avoid_ferries: false, avoid_highways: false } });
  const seen = await open(page, [alpha, bravo]);
  await openTrip(page, /Alpha/);
  await openTrip(page, /Bravo/);
  await update(page);
  await expect(bar(page)).toContainText("Saved as");
  // Nothing was changed: what the trip does not name is not filled in.
  expect(seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.inputs).toEqual(bravo.inputs);
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect.poll(() => seen.plans.length).toBe(1);
  expect(seen.plans[0]).toMatchObject({ drive_mode: "EVERYDAY", has_adapter: false, target_arrival_soc_percent: 20, max_overnight_soc_pct: 80, days: [{ overnight: { until: "08:00", l2_kw: 7, max_soc_pct: 80 } }, {}] });
  expect(seen.plans[0].starting_soc).not.toBe(88);
  expect(seen.plans[0].route_preferences?.avoid_tolls ?? false).toBe(false);
});

test("a home place and defaults that come in late leave an opened trip alone · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { drive_mode: "DISTANCE", has_adapter: true })], {}, async (p) => {
    await p.addInitScript((v) => localStorage.setItem("rivolt:trip-planner:last-trip:v1", v), JSON.stringify({ origin: BOSTON, destination: MIAMI, extraStops: [] }));
    await p.route(/\/api\/settings\/(home-location|planner)$/, async (r) => {
      await hold;
      return r.fulfill({ json: r.request().url().endsWith("planner") ? { drive_mode: "EVERYDAY", has_adapter: false } : { latitude: 30, longitude: -90, label: "Home" } });
    });
  });
  await openTrip(page, /Alpha/);
  const late = Promise.all(["home-location", "planner"].map((u) => page.waitForResponse((r) => r.url().endsWith(`/api/settings/${u}`))));
  go();
  await late;
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.inputs).toMatchObject({ origin: { label: "Denver" }, destination: { label: "Chicago" }, drive_mode: "DISTANCE", has_adapter: true });
});

test("settings and fields the page does not show are kept, and a new destination keeps the stops · @webkit", async ({ page }) => {
  const set = { drive_mode: "SPORT", has_adapter: true, target_soc: "35", starting_soc: "88", route_preferences: { avoid_tolls: true, avoid_ferries: false, avoid_highways: false }, a_later_field: 7 };
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { ...set, extra_stops: [OMAHA], overnight_flags: [false] })]);
  await openTrip(page, /Alpha/);
  await update(page);
  await expect(bar(page)).toContainText("Saved as");
  expect(seen.saves[0].body.inputs).toMatchObject(set);
  const clear = page.getByRole("button", { name: "clear" }).nth(1); // From, To, then the starting charge
  if (await clear.isHidden()) await page.locator("[data-plan-edit]").click();
  await clear.click();
  await page.getByPlaceholder(/^To/).fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save", "plan", "save"]);
  // The drive mode was not touched: it stays the trip's own, also when the page cannot show it.
  expect(seen.saves[1].body.inputs).toMatchObject({ ...set, extra_stops: [{ label: "Omaha" }], destination: { label: "Omaha, US" } });
});

test("a plan is stored with the settings it was made with: a changed one is planned first · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { drive_mode: "EVERYDAY" })], { hold });
  await openTrip(page, /Alpha/);
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect.poll(() => seen.plans.length).toBe(1);
  const more = page.locator("[data-plan-more-toggle]");
  if (await more.isHidden()) await page.locator("[data-plan-edit]").click();
  await more.click();
  await page.getByRole("radio", { name: "Conserve" }).click();
  go();
  await expect(bar(page)).toBeVisible();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan", "plan", "save"]);
  expect(seen.plans.map((p) => p.drive_mode)).toEqual(["EVERYDAY", "DISTANCE"]);
  expect(seen.saves[0].body.inputs.drive_mode).toBe("DISTANCE");
});

test("a trip saved without a departure does not take the one of the trip before it · @webkit", async ({ page }) => {
  const bravo = single("st-b", "Bravo", BOSTON, MIAMI);
  delete (bravo.inputs as J).departure_at;
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { departure_at: "2026-12-30T08:00", departure_local: "2026-12-30T08:00", departure_tz: "America/Chicago" }), bravo]);
  await openTrip(page, /Alpha/);
  await openTrip(page, /Bravo/);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.inputs.departure_at ?? "").toBe("");
});

test("a night added and planned, then planned again and that fails: Save does not store the trip without its plan · @webkit", async ({ page }) => {
  const seen = await open(page, [single("st-a", "Way back", DENVER, CHICAGO)]);
  await openTrip(page, /Way back/);
  await page.locator("[data-plan-edit]").click();
  await page.getByRole("button", { name: /Add (an overnight|a night)/ }).click();
  await page.getByPlaceholder("Search city or place…").fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  const plan = page.locator("[data-plan-submit] button[type=submit]");
  await plan.click();
  await expect(page.getByText(/2-day trip/).first()).toBeVisible();
  let fails = true;
  await page.route("**/api/trips/plan-multiday", (r) => (fails ? (seen.order.push("fails"), r.fulfill({ status: 502, json: { error: "x" } })) : r.fallback()));
  if (await plan.isHidden()) await page.locator("[data-plan-edit]").click();
  await plan.click();
  await expect.poll(() => seen.order).toEqual(["plan-multi", "fails"]);
  await update(page);
  await expect(bar(page).getByRole("alert")).toContainText("“Way back” wasn't saved");
  expect(seen.saves).toHaveLength(0);
  fails = false;
  await update(page);
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(seen.saves[0].body.plan.days.map((d: J) => d.tag)).toEqual(["new", "new"]);
});

const underWay = async (page: Page) => {
  const at = new Date().toISOString();
  await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ rivian_vehicle_id: "sample", display_name: "Sample R1S", model: "R1S" }] } }));
  await page.route("**/api/trips/saved/*/active*", (r) => {
    const alpha = r.request().url().includes("st-a");
    return r.fulfill({ json: { version: 1, saved_trip_id: alpha ? "st-a" : "st-b", kind: "multiday", day_count: 2, remaining_days: 2, state: alpha ? "active" : "upcoming", ...(alpha ? { current_day: 1, phase: "driving", position: { lat: 41, lon: -90, soc: 61, at }, vias_passed: [] } : {}) } });
  });
};
const asked = (tag: string, a: J, b: J) => ({ start_at: T, tz: "America/Chicago", tag, origin: a, days: [{ end: OMAHA, overnight: { l2_kw: 7, until: "08:00", max_soc_pct: 80, name: "Omaha" } }, { end: b }] });
const twoTrips = () => {
  const a = night("st-a", "Alpha", DENVER, CHICAGO), b = night("st-b", "Bravo", BOSTON, MIAMI);
  a.plan.request = asked("Alpha", DENVER, CHICAGO);
  b.plan.request = asked("Bravo", BOSTON, MIAMI);
  return [a, b];
};
const replanHere = async (page: Page) => {
  await page.getByRole("button", { name: "Re-plan from here" }).click();
  await page.getByRole("button", { name: "Re-plan", exact: true }).click();
};

test("Re-plan from here that answers after another trip was opened leaves that trip alone · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, twoTrips(), { hold });
  await underWay(page);
  await openTrip(page, /Alpha/);
  await replanHere(page);
  await expect.poll(() => seen.plans.length).toBe(1);
  await openTrip(page, /Bravo/);
  const late = page.waitForResponse("**/api/trips/plan-multiday");
  go();
  await late;
  await page.evaluate(() => new Promise((r) => setTimeout(r, 200)));
  await update(page);
  await expect.poll(() => seen.saves.length).toBe(1);
  const { plan, name } = seen.saves[0].body;
  expect([name, plan.request.tag, ...plan.days.map((d: J) => d.tag)]).toEqual(["Bravo", "Bravo", "Bravo", "Bravo"]);
});

test("Save waits for Re-plan from here, then stores the new days with their request · @webkit", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, twoTrips(), { hold });
  await underWay(page);
  await openTrip(page, /Alpha/);
  await replanHere(page);
  await expect.poll(() => seen.plans.length).toBe(1);
  await expect(page.getByRole("button", { name: "Update saved trip" })).toBeDisabled();
  go();
  await update(page);
  await expect.poll(() => seen.saves.length).toBe(1);
  const { plan } = seen.saves[0].body;
  expect([plan.request.tag, ...plan.days.map((d: J) => d.tag)]).toEqual(["Alpha", "new", "new"]);
});

for (const [what, status, json] of [
  ["fails", 500, { error: "could not save the trip" }],
  ["meets the limit of a free account", 402, { error: "pro_required" }],
] as const)
  test(`a save that ${what} after another trip was opened names its own trip · @webkit`, async ({ page }) => {
    const { hold, go } = gate();
    const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO), single("st-b", "Bravo", BOSTON, MIAMI)], { hold });
    await page.route(/saved\/st-a$/, (r) => r.fulfill({ status, json }));
    await openTrip(page, /Alpha/);
    await swap(page);
    await update(page);
    await expect.poll(() => seen.plans.length).toBe(1);
    await openTrip(page, /Bravo/);
    go();
    await expect(bar(page)).toContainText(status === 402 ? "“Alpha” wasn't saved." : "Couldn't save “Alpha”: ");
  });

const save = async (page: Page, name: string) => {
  await bar(page).getByRole("button", { name: "Update saved trip" }).click();
  await page.locator("#save-trip-name").fill(name);
  await bar(page).getByRole("button", { name: /^(Save|Update)$/ }).click();
};

test("every kind of trip, opened in turn and updated unchanged, is stored exactly as it was · @webkit", async ({ page }) => {
  test.slow(); // eight trips, one after the other: 27 to 30 s on GitHub's WebKit runner, and the limit is 30 s
  const kind = (id: string, name: string, plan: J | null, inputs: J, x: J = {}) => ({ id, name, created_at: T, updated_at: T, inputs, ...(plan ? { plan } : {}), ...x });
  const one = (tag: string) => ({ ...DEMO_PLAN, made_for: tag });
  const days = (tag: string, x: J = {}) => ({ kind: "multiday", request: asked(tag, DENVER, CHICAGO), days: [dayOf(1, tag), dayOf(2, tag)], total, ...x });
  const settings = { max_overnight_soc_pct: 95, overnight_l2_kw: 0, overnight_departure_local: "05:15" };
  const trips = [
    kind("st-a", "Web nights", days("a"), { origin: DENVER, destination: CHICAGO, extra_stops: [OMAHA], target_soc: "35", starting_soc: "88", drive_mode: "DISTANCE", has_adapter: true, departure_at: "2027-03-02T09:00", departure_local: "2027-03-02T08:00", departure_tz: "America/Denver", route_preferences: { avoid_tolls: true, avoid_ferries: false, avoid_highways: false }, overnight_flags: [true], ...settings, overnight_settings: [{ lat: OMAHA.lat, lon: OMAHA.lon, until: "05:15", l2_kw: 0, max_soc_pct: 95 }] }),
    kind("st-b", "App nights", days("b", { far_future: true }), { origin: BOSTON, destination: MIAMI, extra_stops: [OMAHA], target_soc: "20", starting_soc: "", departure_at: "", overnight_flags: [true] }),
    kind("st-c", "Sport", one("c"), { origin: DENVER, destination: MIAMI, extra_stops: [], drive_mode: "SPORT", has_adapter: false, target_soc: "", starting_soc: "71", departure_at: "", a_later_field: 7 }),
    kind("st-d", "App day", one("d"), { origin: CHICAGO, destination: BOSTON, extra_stops: [], target_soc: "20", starting_soc: "", departure_at: "" }),
    kind("st-e", "Old nights", days("e", { request: undefined, total: undefined, a_later_field: 1 }), { origin: DENVER, destination: BOSTON, extra_stops: [OMAHA], overnight_flags: [true], max_overnight_soc_pct: 90, overnight_limit_mode: "hours", overnight_parked_hours: 10 }),
    kind("st-f", "Web day", one("f"), { origin: BOSTON, destination: CHICAGO, extra_stops: [OMAHA], target_soc: "15", starting_soc: "", drive_mode: "EVERYDAY", has_adapter: true, departure_at: "2027-01-05T07:30", overnight_flags: [false] }),
    kind("st-g", "Old day", one("g"), { origin: MIAMI, destination: CHICAGO }),
    kind("st-h", "Never planned", null, { origin: MIAMI, destination: DENVER, extra_stops: [], overnight_flags: [] }),
  ];
  const was = trips.map(({ name, inputs, plan }) => JSON.stringify({ name, inputs, plan }));
  const seen = await open(page, trips, {}, (p) => p.route(/\/api\/settings\/planner$/, (r) => r.fulfill({ json: { drive_mode: "DISTANCE", has_adapter: true } })));
  for (const [i, t] of trips.entries()) {
    const zone = t.inputs.departure_local ? page.waitForResponse("**/api/trips/zones") : null;
    await openTrip(page, new RegExp(t.name));
    await zone;
    if (t.plan) await update(page);
    else {
      await page.getByRole("tab", { name: /^Saved/ }).click();
      await page.getByRole("button", { name: "Update", exact: true }).last().click();
    }
    await expect.poll(() => seen.saves.length).toBe(i + 1);
  }
  expect(seen.order).toEqual(trips.map(() => "save"));
  seen.saves.forEach(({ url, body }, i) => {
    expect(url).toBe(`/trips/saved/${trips[i].id}`);
    expect(JSON.stringify({ name: body.name, inputs: body.inputs, plan: body.plan }), trips[i].name).toBe(was[i]);
    expect(Object.keys(body).sort()).toEqual(trips[i].plan ? ["inputs", "name", "plan"] : ["inputs", "name"]);
  });
});

test("a trip saved under a new name takes all of its own along, and the next trip none of it · @webkit", async ({ page }) => {
  const sport = { drive_mode: "SPORT", a_later_field: 7 };
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, sport), single("st-b", "Bravo", BOSTON, MIAMI)]);
  await openTrip(page, /Alpha/);
  await save(page, "Charlie");
  await expect(bar(page)).toContainText("Saved as");
  expect(seen.saves[0]).toMatchObject({ method: "POST", body: { name: "Charlie", inputs: sport, plan: { made_for: "Alpha" } } });
  await openTrip(page, /Bravo/);
  await save(page, "Delta");
  await expect.poll(() => seen.saves.length).toBe(2);
  expect(seen.saves[1]).toMatchObject({ method: "POST", body: { name: "Delta", plan: { made_for: "Bravo" } } });
  expect(seen.saves[1].body.inputs).toEqual(single("st-b", "Bravo", BOSTON, MIAMI).inputs);
  expect(seen.order).toEqual(["save", "save"]);
});

test("a changed drive mode is written with the other truck settings, and nothing else · @webkit", async ({ page }) => {
  const seen = await open(page, [{ ...single("st-a", "Alpha", DENVER, CHICAGO), inputs: { origin: DENVER, destination: CHICAGO } }]);
  await openTrip(page, /Alpha/);
  const more = page.locator("[data-plan-more-toggle]");
  if (await more.isHidden()) await page.locator("[data-plan-edit]").click();
  await more.click();
  await page.getByRole("radio", { name: "Conserve" }).click();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan", "save"]);
  expect(seen.plans[0].drive_mode).toBe("DISTANCE");
  expect(seen.saves[0].body.inputs).toEqual({ origin: DENVER, destination: CHICAGO, drive_mode: "DISTANCE", has_adapter: false, target_soc: "20", starting_soc: "" });
});

test("a new start takes the departure to its own clock, also when the trip is opened again · @webkit", async ({ page }) => {
  const alpha = single("st-a", "Alpha", DENVER, BOSTON, { departure_at: "2027-03-02T09:00", departure_local: "2027-03-02T08:00", departure_tz: "America/Denver" });
  const seen = await open(page, [alpha], {}, (p) =>
    p.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: { lon?: number; longitude?: number }[] }).points.map((x) => ((x.lon ?? x.longitude)! < -100 ? "America/Denver" : "America/New_York")) } })),
  );
  await openTrip(page, /Alpha/);
  const zone = page.waitForResponse("**/api/trips/zones");
  await swap(page);
  await zone;
  await update(page);
  await expect.poll(() => seen.saves.length).toBe(1);
  expect(seen.saves[0].body.inputs).toMatchObject({ origin: { label: "Boston" }, departure_local: "2027-03-02T08:00", departure_tz: "America/New_York" });
  await page.reload();
  await openTrip(page, /Alpha/);
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect.poll(() => seen.plans.length).toBe(2);
  expect(seen.plans.map((p) => new Date(p.depart_at).toISOString())).toEqual(["2027-03-02T13:00:00.000Z", "2027-03-02T13:00:00.000Z"]);
});

test("a trip deleted on another device is saved as a new one · @webkit", async ({ page }) => {
  const trips = [single("st-a", "Alpha", DENVER, CHICAGO), single("st-b", "Bravo", BOSTON, MIAMI)];
  const seen = await open(page, trips);
  await openTrip(page, /Alpha/);
  trips.shift();
  // Deleting the other one reads the list again.
  page.on("dialog", (d) => void d.accept());
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name: "delete", exact: true }).last().click();
  await expect(page.getByRole("button", { name: "delete", exact: true })).toHaveCount(0);
  await page.getByRole("tab", { name: "Planner" }).click();
  await bar(page).getByRole("button", { name: "Save trip" }).click();
  await bar(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => seen.saves.map((s) => s.method)).toEqual(["POST"]);
});

const KEARNEY = pt("Kearney", 40.7, -99.08);
// An older trip: a stop, then a night that names its charge limit only.
const oldNight = () => ({ ...night("st-a", "Alpha", DENVER, CHICAGO), inputs: { origin: DENVER, destination: CHICAGO, extra_stops: [KEARNEY, OMAHA], drive_mode: "SPORT", overnight_flags: [false, true], max_overnight_soc_pct: 90, a_later_field: 7 } });
const openForm = async (page: Page, what: ReturnType<Page["locator"]>) => {
  if (await what.isHidden()) await page.locator("[data-plan-edit]").click();
  await expect(what).toBeVisible();
};

test("a changed night is written with all of its settings, and nothing else · @webkit", async ({ page }) => {
  const seen = await open(page, [oldNight()]);
  await openTrip(page, /Alpha/);
  const leave = page.locator("[data-overnight-stop] input[type=time]");
  await openForm(page, leave);
  await leave.fill("06:15");
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan-multi", "save"]);
  expect(seen.plans[0].days.map((d: J) => d.overnight?.until)).toEqual(["06:15", undefined]);
  expect(seen.saves[0].body.inputs).toEqual({ ...oldNight().inputs, overnight_l2_kw: 7, overnight_departure_local: "06:15", overnight_settings: [{ lat: OMAHA.lat, lon: OMAHA.lon, until: "06:15", l2_kw: 7, max_soc_pct: 90 }] });
});

test("a stop taken out takes its place among the nights with it, and nothing else changes · @webkit", async ({ page }) => {
  const seen = await open(page, [oldNight()]);
  await openTrip(page, /Alpha/);
  const remove = page.getByRole("button", { name: "remove stop 1: Kearney" });
  const more = page.locator("[data-plan-more-toggle]");
  await openForm(page, more);
  await more.click();
  await remove.click();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan-multi", "save"]);
  expect(seen.plans[0].days).toHaveLength(2);
  expect(seen.saves[0].body.inputs).toEqual({ ...oldNight().inputs, extra_stops: [OMAHA], overnight_flags: [true], overnight_l2_kw: 7, overnight_departure_local: "08:00", overnight_settings: [{ lat: OMAHA.lat, lon: OMAHA.lon, until: "08:00", l2_kw: 7, max_soc_pct: 90 }] });
});
