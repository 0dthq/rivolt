import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi, VEHICLE_ID, withLine } from "./stub";

// "Send to truck" on a planned trip. Every answer is made in the browser: nothing here reaches a server, let alone Rivian.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

type Sent = { send_id: string; stops: { name: string; place_id?: string; lat: number; lon: number }[] };

type Pt = { lat: number; lon: number; label: string };
const HOME: Pt = { lat: 40, lon: -100, label: "Home" };
const DES_MOINES: Pt = { lat: 41.59, lon: -95, label: "Des Moines" };
const OMAHA: Pt = { lat: 41.26, lon: -95, label: "Omaha" };
const WHEN = "2026-10-17T00:00:00Z";

// The sample plan, from and to the given places: a route ends where it was asked to.
const planFor = (from: Omit<Pt, "label">, to: Omit<Pt, "label">) => {
  const [route] = DEMO_PLAN.Routes;
  const w = route.Waypoints;
  const move = (x: (typeof w)[number], p: Omit<Pt, "label">) => ({ ...x, Latitude: p.lat, Longitude: p.lon });
  return { ...DEMO_PLAN, Routes: [{ ...route, Waypoints: [move(w[0], from), ...w.slice(1, -1), move(w[w.length - 1], to)] }] };
};

const day = (index: number, from: Pt, to: Pt, night: boolean, plan = planFor(from, to)) => ({
  index,
  plan,
  depart_at: "2026-10-20T13:00:00Z",
  arrive_at: "2026-10-20T20:00:00Z",
  start: { latitude: from.lat, longitude: from.lon, label: from.label },
  end: { latitude: to.lat, longitude: to.lon, label: to.label },
  departure_soc: 90,
  arrival_soc: 24,
  destination_reached: true,
  soc_below_limit: false,
  ...(night ? { overnight: { name: to.label, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
  costs: DEMO_PLAN.costs,
});
const TOTAL = { distance_meters: 900_000, drive_duration_sec: 30_000, charging_duration_sec: 3_000 };

async function openSaved(page: Page, name: RegExp) {
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name }).first().click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
}

async function changeTo(page: Page, to: string) {
  await page.getByRole("button", { name: "Clear To" }).click();
  await page.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill(to);
  await page.getByRole("button", { name: new RegExp(to) }).first().click();
}

async function planned(page: Page, o: { on?: boolean; canSend?: boolean; answer?: object; days?: boolean; trucks?: 2; failedDay2?: boolean } = {}) {
  await stubApi(page);
  const sent: Sent[] = [];
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/service/enabled", (r) => r.fulfill(json({ prep: false, tracker: false, send_to_truck: o.on ?? true })));
  await page.route("**/api/send-to-truck/**", (r) => {
    if (r.request().method() !== "POST") return r.fulfill(json({ can_send: o.canSend ?? true, reason: "" }));
    sent.push(r.request().postDataJSON() as Sent);
    return r.fulfill(json(o.answer ?? { result: "sent" }));
  });
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(json({ vehicles: [{ id: "o1", rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S" }, ...(o.trucks ? [{ id: "o2", rivian_vehicle_id: "second-truck", display_name: "Sample R1T", model: "R1T" }] : [])] })));
  // The stub knows where the first truck is; the second one is parked at home too.
  await page.route("**/api/trips/start/second-truck", (r) => r.fulfill(json({ position: { lat: HOME.lat, lon: HOME.lon, soc: 80, at: new Date().toISOString() } })));
  await page.route("**/api/geocode*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q") ?? "";
    return r.fulfill(json([{ name: q, admin1: "US", country: "", latitude: q.startsWith("Des") ? 41.59 : 41.26, longitude: -95 }]));
  });
  await page.route("**/api/trips/plan", (r) => {
    const w = (r.request().postDataJSON() as { waypoints: { latitude: number; longitude: number }[] }).waypoints.map((x) => ({ lat: x.latitude, lon: x.longitude }));
    return r.fulfill(json(planFor(w[0], w[w.length - 1])));
  });
  await page.route("**/api/trips/plan-multiday", (r) =>
    r.fulfill(json({ days: [day(1, HOME, DES_MOINES, true), ...(o.failedDay2 ? [] : [day(2, DES_MOINES, OMAHA, false)])], total: TOTAL, ...(o.failedDay2 ? { failed_day: 2 } : {}) })),
  );
  await page.goto("/trips/plan");
  const bar = page.locator("[data-plan-bar]");
  await expect(bar.locator("[data-plan-field][data-heading='From']")).toContainText("Home"); // filled in: the truck is parked there
  await expect(bar.getByRole("button", { name: "Clear From" })).toBeVisible(); // not just the Home chip of an empty row
  await bar.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  if (o.days) {
    await bar.getByRole("button", { name: "+ Add an overnight" }).click();
    await bar.getByPlaceholder("Search city or place…").fill("Des Moines");
    await page.getByRole("button", { name: /Des Moines/ }).first().click();
  }
  await page.getByRole("button", { name: o.days ? "Plan 2-day trip" : "Plan trip" }).click();
  // The result is on screen, so a missing button is really missing.
  await expect(page.getByRole("button", { name: /^Save trip/ }).first()).toBeVisible();
  return sent;
}

for (const theme of ["dark", "light"] as const) {
  for (const width of [393, 1440]) {
    test(`look at the trip, send it once, read the answer · ${width} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      const sent = await planned(page);
      const box = page.locator("[data-send-to-truck]");
      const shot = async (n: string) => {
        await box.scrollIntoViewIfNeeded();
        await page.screenshot({ path: path.join(SHOTS, `send-to-truck-${n}-${width}-${theme}.png`) });
      };
      await expect(box.getByRole("button", { name: "Send to truck" })).toBeVisible();
      await shot("button");
      await box.getByRole("button", { name: "Send to truck" }).click();
      await expect(box.getByText(/^Send this trip to .+\?$/)).toBeVisible();
      await expect(box.getByText("Omaha")).toBeVisible();
      expect(sent).toHaveLength(0);
      await shot("confirm");
      await box.getByRole("button", { name: "Send", exact: true }).click();
      await expect(box.getByRole("status")).toContainText("Rivian accepted the trip.");
      await shot("accepted");
      expect(sent).toHaveLength(1);
      expect(sent[0].stops.map((s) => s.name)).toEqual(["Home", "Sample Fast Charge, Barstow", "Omaha"]);
      expect(sent[0].stops[1].place_id).toBe("demo-1");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}

test("each day of a multi-day trip has its own button and sends that day", async ({ page }) => {
  const sent = await planned(page, { days: true, answer: { result: "unknown" } });
  const boxes = page.locator("[data-send-to-truck]");
  await expect(boxes).toHaveCount(2);
  await boxes.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "send-to-truck-days.png"), fullPage: true });
  await boxes.first().getByRole("button", { name: "Send to truck" }).click();
  await boxes.first().getByLabel("Include Rivolt's charging stops").uncheck();
  await boxes.first().getByRole("button", { name: "Send", exact: true }).click();
  await expect(boxes.first().getByRole("status")).toContainText("may or may not have arrived");
  await expect(boxes.last().getByRole("status")).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].stops.map((s) => s.name)).toEqual(["Home", "Des Moines"]);
});

for (const running of [true, false]) {
  test(`a trip on screen ${running ? "can't be sent while a new plan is running" : "goes with its own places after a new plan has failed"}`, async ({ page }) => {
    const sent = await planned(page);
    const [from, to] = [{ ...HOME, label: "Old start" }, { ...DES_MOINES, label: "Old end" }];
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Old trip", inputs: { origin: from, destination: to, extra_stops: [] }, plan: planFor(from, to), created_at: WHEN, updated_at: WHEN }] }));
    let asked = 0;
    await page.route("**/api/trips/plan", (r) => {
      asked++;
      return running ? undefined : r.fulfill({ status: 400, json: { error: "no route" } });
    });
    await openSaved(page, /Old trip/);
    const box = page.locator("[data-send-to-truck]");
    await expect(box).toBeVisible();
    await changeTo(page, "Omaha");
    await page.getByRole("button", { name: /^(Plan trip|Plan again|Re-?plan)/ }).first().click();
    await expect.poll(() => asked).toBeGreaterThan(0);
    if (running) {
      await expect(box.getByRole("button", { name: "Send to truck" })).toBeDisabled();
      expect(sent).toHaveLength(0);
      return;
    }
    await box.getByRole("button", { name: "Send to truck" }).click();
    await expect(box.getByText("Old end")).toBeVisible();
    await box.getByRole("button", { name: "Send", exact: true }).click();
    await expect(box.getByRole("status")).toBeVisible();
    expect(sent.at(-1)?.stops.at(-1)).toEqual({ name: "Old end", lat: to.lat, lon: to.lon });
  });
}

test("a saved trip goes with its own places while the form holds others that are not planned yet", async ({ page }) => {
  const sent = await planned(page);
  const [from, to] = [{ ...HOME, label: "Old start" }, { ...DES_MOINES, label: "Old end" }];
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Old trip", inputs: { origin: from, destination: to, extra_stops: [] }, plan: planFor(from, to), created_at: WHEN, updated_at: WHEN }] }));
  await openSaved(page, /Old trip/);
  await changeTo(page, "Omaha");
  await expect(page.locator("[data-plan-field][data-heading='To']").first()).toContainText("Omaha");
  const box = page.locator("[data-send-to-truck]");
  await box.getByRole("button", { name: "Send to truck" }).click();
  await expect(box.getByText("Old end")).toBeVisible();
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toBeVisible();
  expect(sent).toHaveLength(1);
  expect(sent[0].stops.at(-1)).toEqual({ name: "Old end", lat: to.lat, lon: to.lon });
});

// A day used to come with up to three routes, of which only the first was ever shown; the server now sends that one alone. Nothing a person sees
// or sends may tell the two apart: the page, the map, a day sent to the truck, a re-plan from here.
for (const width of [393, 1280]) test(`a trip whose days come with one route is the same as with three · ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 900 });
  const sent = await planned(page);
  const truck: Pt = { lat: 41, lon: -98, label: "Current location" };
  const position = { lat: truck.lat, lon: truck.lon, soc: 61, at: WHEN };
  const night = { l2_kw: 7, until: "08:00", max_soc_pct: 80, name: DES_MOINES.label };
  const days = (routes: number, from: Pt) => [day(1, from, DES_MOINES, true), day(2, DES_MOINES, OMAHA, false)].map((d) => {
    const [r] = withLine(d.plan).Routes;
    const other = (n: number) => ({ ...r, TotalDriveDistanceMeters: 111_000 * n, TotalDriveDurationSec: 7_777 * n, ArrivalSoC: 11 * n, Waypoints: r.Waypoints.map((w, i) => (i === 1 ? { ...w, Name: `Other charger ${n}` } : w)) });
    const cost = DEMO_PLAN.costs[0];
    return { ...d, plan: { ...d.plan, Routes: [r, other(1), other(2)].slice(0, routes) }, costs: [cost, { ...cost, dcfc_spend_low: 71, dcfc_spend_high: 72 }, { ...cost, dcfc_spend_low: 81, dcfc_spend_high: 82 }].slice(0, routes) };
  });
  const look = async (routes: number) => {
    sent.length = 0;
    const plan = { kind: "multiday", request: { start_at: "2026-10-20T13:00:00Z", tz: "America/Chicago", origin: HOME, days: [{ end: DES_MOINES, overnight: night }, { end: OMAHA }] }, days: days(routes, HOME), total: TOTAL };
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-md", name: "Two days", inputs: { origin: HOME, destination: OMAHA, extra_stops: [DES_MOINES], overnight_flags: [true] }, plan, created_at: WHEN, updated_at: WHEN }] }));
    await page.route("**/api/trips/saved/st-md/active*", (r) => r.fulfill({ json: { version: 1, saved_trip_id: "st-md", kind: "multiday", day_count: 2, remaining_days: 2, state: "active", current_day: 1, phase: "driving", position, vias_passed: [] } }));
    const asked: object[] = [];
    await page.route("**/api/trips/plan-multiday", (r) => {
      asked.push({ ...(r.request().postDataJSON() as object), start_at: "" });
      return r.fulfill({ json: { days: days(routes, truck), total: TOTAL, from_position: position } });
    });
    const seen: unknown[] = [];
    const see = async () => {
      await expect(page.getByRole("button", { name: "Send to truck" })).toHaveCount(2);
      const maps = page.locator("[data-map-canvas]");
      await expect(maps).toHaveCount(2); // a day's map mounts after its card
      for (const m of await maps.all()) {
        await m.scrollIntoViewIfNeeded();
        await expect(m).toHaveAttribute("data-map-drawn", /^[1-9]/);
      }
      // Each map's chargers answer in their own time, and the line that says so is read with the page.
      for (const chips of await page.locator("[data-map-chips]").all()) await expect(chips).toContainText("No chargers in this area");
      seen.push(await page.locator("main").innerText(), await maps.count(), await page.locator("main button").count(), await page.locator(".maplibregl-marker").count());
    };
    const send = async (i: number) => {
      const box = page.locator("[data-send-to-truck]").nth(i);
      await box.getByRole("button", { name: "Send to truck" }).click();
      await box.getByRole("button", { name: "Send", exact: true }).click();
      await expect(box.getByRole("status")).toBeVisible();
    };
    await openSaved(page, /Two days/);
    await expect(page.locator("[data-replan]")).toBeVisible();
    await see();
    await send(0);
    await send(1);
    const panel = page.locator("[data-replan]");
    await panel.getByRole("button", { name: "Re-plan from here" }).click();
    await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
    await expect.poll(() => asked.length).toBe(1);
    await expect(page.locator("[data-send-to-truck]").first().getByRole("status")).toHaveCount(0);
    await see();
    await send(0);
    seen.push(asked, sent.map((x) => ({ ...x, send_id: "" })));
    return seen;
  };
  const three = await look(3);
  expect(three[0]).toContain("Day 2");
  expect(three[0]).not.toContain("Other charger");
  expect(three.at(-1)).toHaveLength(3);
  expect(await look(1)).toEqual(three);
});

test("with two trucks the trip goes to the one picked on Now", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rivolt.selectedVehicleID", "second-truck"));
  const to: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/api/send-to-truck/")) to.push(new URL(r.url()).pathname);
  });
  const planFors: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/trips/plan")) planFors.push((r.postDataJSON() as { vehicle_id: string }).vehicle_id);
  });
  await planned(page, { trucks: 2 });
  await expect(page.getByRole("link", { name: "Pick another on Now" })).toBeVisible();
  const box = page.locator("[data-send-to-truck]");
  await box.getByRole("button", { name: "Send to truck" }).click();
  await expect(box.getByText("Send this trip to Sample R1T?")).toBeVisible();
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toBeVisible();
  expect(to).toEqual(["/api/send-to-truck/second-truck"]);
  expect(planFors).toEqual(["second-truck"]);
});

// Save used to store changed places with the plan made before the change; such trips are still in people's lists.
test("no button on an old plan that was saved with another destination", async ({ page }) => {
  await planned(page);
  const trip = { id: "st-a", name: "Old trip", inputs: { origin: HOME, destination: DES_MOINES, extra_stops: [] }, plan: planFor(HOME, DES_MOINES), created_at: WHEN, updated_at: WHEN };
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [trip] }));
  await openSaved(page, /Old trip/);
  await expect(page.locator("[data-send-to-truck]")).toBeVisible();
  trip.inputs = { ...trip.inputs, destination: OMAHA };
  await openSaved(page, /Old trip/);
  await expect(page.getByRole("button", { name: "Update saved trip" })).toBeVisible();
  await expect(page.locator("[data-send-to-truck]")).toHaveCount(0);
});

test("a first day whose next day failed goes to its night, not to the trip's end", async ({ page }) => {
  const sent = await planned(page, { days: true, failedDay2: true });
  const box = page.locator("[data-send-to-truck]");
  await expect(box).toHaveCount(1);
  await box.getByRole("button", { name: "Send to truck" }).click();
  await expect(box.getByText("Des Moines")).toBeVisible();
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toBeVisible();
  expect(sent[0].stops.at(-1)).toEqual({ name: "Des Moines", lat: DES_MOINES.lat, lon: DES_MOINES.lon });
});

test("after a re-plan from here a day starts at the truck", async ({ page }) => {
  const sent = await planned(page);
  const truck: Pt = { lat: 41, lon: -98, label: "Current location" };
  const night = { l2_kw: 7, until: "08:00", max_soc_pct: 80, name: DES_MOINES.label };
  const position = { lat: truck.lat, lon: truck.lon, soc: 61, at: WHEN };
  const plan = {
    kind: "multiday",
    request: { start_at: "2026-10-20T13:00:00Z", tz: "America/Chicago", origin: HOME, days: [{ end: DES_MOINES, overnight: night }, { end: OMAHA }] },
    days: [day(1, HOME, DES_MOINES, true), day(2, DES_MOINES, OMAHA, false)],
    total: TOTAL,
  };
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-md", name: "Two days", inputs: { origin: HOME, destination: OMAHA, extra_stops: [DES_MOINES], overnight_flags: [true] }, plan, created_at: WHEN, updated_at: WHEN }] }));
  await page.route("**/api/trips/saved/st-md/active*", (r) => r.fulfill({ json: { version: 1, saved_trip_id: "st-md", kind: "multiday", day_count: 2, remaining_days: 2, state: "active", current_day: 1, phase: "driving", position, vias_passed: [] } }));
  let answer = () => {};
  const waiting = new Promise<void>((ok) => (answer = ok));
  await page.route("**/api/trips/plan-multiday", async (r) => {
    await waiting;
    return r.fulfill({ json: { days: [day(1, truck, DES_MOINES, true), day(2, DES_MOINES, OMAHA, false)], total: TOTAL, from_position: position } });
  });
  await openSaved(page, /Two days/);
  const first = page.locator("[data-send-to-truck]").first().getByRole("button", { name: "Send to truck" });
  await expect(first).toBeEnabled();
  const panel = page.locator("[data-replan]");
  await panel.getByRole("button", { name: "Re-plan from here" }).click();
  await panel.getByRole("button", { name: "Re-plan", exact: true }).click();
  await expect(first).toBeDisabled(); // while the new days are worked out
  answer();
  await expect(first).toBeEnabled();
  await first.click();
  const box = page.locator("[data-send-to-truck]").first();
  await box.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box.getByRole("status")).toBeVisible();
  expect(sent[0].stops[0]).toEqual({ name: "Current location", lat: truck.lat, lon: truck.lon });
  expect(sent[0].stops.at(-1)?.name).toBe("Des Moines");
});

for (const [name, o] of [["the flag is off", { on: false }], ["the account may not send", { canSend: false }]] as const) {
  test(`no button when ${name}`, async ({ page }) => {
    await planned(page, o);
    await expect(page.locator("[data-send-to-truck]")).toHaveCount(0);
  });
}
