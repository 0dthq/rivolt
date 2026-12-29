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
  test(`a trip by days is not saved when ${what}, and Save tries again`, async ({ page }) => {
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

test("a trip by days that ends short of the destination has all its days and is saved", async ({ page }) => {
  const seen = await open(page, [night("st-a", "Way back", DENVER, CHICAGO)], { multi: { days: [dayOf(1, "new"), { ...dayOf(2, "new"), destination_reached: false }], total, failed_day: 2, error: "Day 2 doesn't get there" } });
  await openTrip(page, /Way back/);
  await swap(page);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan-multi", "save"]);
  expect(seen.saves[0].body.plan.days).toHaveLength(2);
});

test("an unchanged trip by days is saved straight away, with its own days and request", async ({ page }) => {
  const seen = await open(page, [night("st-a", "Way back", DENVER, CHICAGO)]);
  await openTrip(page, /Way back/);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.plan).toMatchObject({ request: { tag: "Way back" }, days: [{ tag: "Way back" }, { tag: "Way back" }] });
});

test("an answer without a route is not saved", async ({ page }) => {
  const seen = await open(page, [single("st-a", "Way back", DENVER, CHICAGO)], { single: { ...DEMO_PLAN, Routes: [] } });
  await openTrip(page, /Way back/);
  await swap(page);
  await update(page);
  await expect(bar(page).getByRole("alert")).toHaveText("“Way back” wasn't saved: the trip couldn't be planned. Rivian's planner didn't return a route.");
  expect(seen.saves).toHaveLength(0);
});

for (const kind of ["one day", "by days"] as const) {
  const make = kind === "one day" ? single : night;
  test(`another trip opened while Save plans stays itself, ${kind}`, async ({ page }) => {
    const { hold, go } = gate();
    const seen = await open(page, [make("st-a", "Alpha", DENVER, CHICAGO), make("st-b", "Bravo", BOSTON, MIAMI)], { hold });
    await openTrip(page, /Alpha/);
    await swap(page);
    await update(page);
    await expect.poll(() => seen.plans.length).toBe(1);
    await openTrip(page, /Bravo/);
    go();
    await expect(bar(page)).toContainText("Saved as “Alpha”");
    expect(seen.saves[0]).toMatchObject({ url: "/trips/saved/st-a", body: { name: "Alpha", inputs: { origin: { label: "Chicago" } } } });
    if (kind === "by days") expect(seen.saves[0].body.plan.request.origin.label).toBe("Chicago");
    await update(page);
    await expect.poll(() => seen.saves.length).toBe(2);
    expect(seen.order.filter((x) => x !== "save")).toHaveLength(1); // Bravo is unchanged: not planned
    expect(seen.saves[1]).toMatchObject({ url: "/trips/saved/st-b", body: { name: "Bravo", inputs: { origin: { label: "Boston" }, destination: { label: "Miami" } } } });
    expect(kind === "by days" ? seen.saves[1].body.plan.request.tag : seen.saves[1].body.plan.made_for).toBe("Bravo");
  });

  test(`a plan that comes in after another trip was opened leaves that trip alone, ${kind}`, async ({ page }) => {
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

test("a save that fails after another trip was opened names its own trip, and is gone with the next one", async ({ page }) => {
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

test("Re-plan now after a night was added plans by days, and Save keeps that plan", async ({ page }) => {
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

test("changed while Save plans: the places of the press go with their plan, and the change is planned by the next Save", async ({ page }) => {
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

test("another trip opened while the save itself is on its way: the Saved tab then updates that trip", async ({ page }) => {
  const { hold, go } = gate();
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO), single("st-b", "Bravo", BOSTON, MIAMI)], { holdSave: hold });
  await openTrip(page, /Alpha/);
  await update(page);
  await openTrip(page, /Bravo/);
  go();
  await expect(bar(page)).toContainText("Saved as “Alpha”");
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await expect(page.getByPlaceholder(/^(Update|Save current)/)).toHaveValue("Bravo");
  await page.getByRole("button", { name: "Update", exact: true }).last().click();
  await expect.poll(() => seen.saves.map((s) => [s.url, s.body.name, s.body.inputs.origin.label])).toEqual([["/trips/saved/st-a", "Alpha", "Denver"], ["/trips/saved/st-b", "Bravo", "Boston"]]);
});

test("a trip that names no settings, as the app saves it, does not take those of the trip before it", async ({ page }) => {
  const bravo = { ...single("st-b", "Bravo", BOSTON, MIAMI), inputs: { origin: BOSTON, destination: MIAMI, extra_stops: [] } };
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { drive_mode: "DISTANCE", has_adapter: true, target_soc: "35", starting_soc: "88", departure_at: "2026-12-30T08:00", route_preferences: { avoid_tolls: true, avoid_ferries: false, avoid_highways: false } }), bravo]);
  await openTrip(page, /Alpha/);
  await openTrip(page, /Bravo/);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.inputs).toMatchObject({ drive_mode: "EVERYDAY", has_adapter: false, target_soc: "20", starting_soc: "", departure_at: "" });
  expect(seen.saves[0].body.inputs.route_preferences).toBeUndefined();
});

test("a home place and defaults that come in late leave an opened trip alone", async ({ page }) => {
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

test("settings and fields the page does not show are kept, and a new destination keeps the stops", async ({ page }) => {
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
  // Planned again with a mode the page can ask for: that is the plan's, so that is what is stored.
  expect(seen.saves[1].body.inputs).toMatchObject({ ...set, drive_mode: "EVERYDAY", extra_stops: [{ label: "Omaha" }], destination: { label: "Omaha, US" } });
});

test("a plan is stored with the settings it was made with: a changed one is planned first", async ({ page }) => {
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

test("a trip saved without a departure does not take the one of the trip before it", async ({ page }) => {
  const bravo = single("st-b", "Bravo", BOSTON, MIAMI);
  delete (bravo.inputs as J).departure_at;
  const seen = await open(page, [single("st-a", "Alpha", DENVER, CHICAGO, { departure_at: "2026-12-30T08:00", departure_local: "2026-12-30T08:00", departure_tz: "America/Chicago" }), bravo]);
  await openTrip(page, /Alpha/);
  await openTrip(page, /Bravo/);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["save"]);
  expect(seen.saves[0].body.inputs.departure_at ?? "").toBe("");
});
