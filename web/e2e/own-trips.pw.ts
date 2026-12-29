import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";

// Own road trips (design keys whole_trip and own_trips): picking drives and charges, saving, changing and deleting. Everything here is made up.
// SHOTS_DIR makes the owner's stills.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const end = (start: string, min: number) => new Date(Date.parse(start) + min * 60_000).toISOString();
const act = (kind: "drive" | "charge", id: string, start: string, min: number, o: object) => ({ kind, id, vehicle_id: VEHICLE_ID, date: start.slice(0, 10), started_at: start, ended_at: end(start, min), ...o });
const LAKE = { trip_id: "own_lake", name: "Lake again", started_at: "2026-10-05T14:00:00Z", ended_at: "2026-10-05T15:00:00Z" };
const LIST = [
  act("drive", "d1", "2026-10-03T14:00:00Z", 125, { miles: 128, name: "Pine Hollow area" }), act("charge", "f1", "2026-10-03T16:08:00Z", 1, { place: "fast", failed: true, name: "Example Charging Pine Hollow" }), act("charge", "f2", "2026-10-03T16:12:00Z", 1, { place: "fast", failed: true, name: "Example Charging Pine Hollow" }),
  act("charge", "c1", "2026-10-03T16:20:00Z", 42, { place: "fast", kwh_added: 66, name: "Example Charging Pine Hollow" }), act("drive", "d2", "2026-10-03T17:10:00Z", 120, { miles: 121, name: "Lake Foo area" }),
  act("drive", "d3", "2026-10-04T18:00:00Z", 20, { miles: 9, name: "Lake Foo area" }), act("charge", "c2", "2026-10-04T19:00:00Z", 540, { place: "away", kwh_added: 58, name: "Lake Foo area" }),
  act("drive", "d4", "2026-10-05T14:00:00Z", 60, { miles: 40, name: "Cedar Bend area", trip: LAKE }), act("drive", "d5", "2026-10-05T20:00:00Z", 30, { miles: 14, place: "home" }),
];
type Trip = { trip_id: string; title: string; drive_ids: string[]; charge_ids: string[]; own: boolean };
const AUTO: Trip = { trip_id: "trip_d1", title: "", drive_ids: ["d1", "d2", "d3"], charge_ids: ["f1", "f2", "c1", "c2"], own: false };

function page_(t: Trip, extra: object = {}, list: typeof LIST = LIST) {
  const mine = list.filter((a) => (a.kind === "drive" ? t.drive_ids : t.charge_ids).includes(a.id));
  const dates = [...new Set(mine.map((a) => a.date))];
  const miles = mine.reduce((s, a) => s + ((a as { miles?: number }).miles ?? 0), 0);
  const trip = { trip_id: t.trip_id, name: t.title || undefined, own: t.own || undefined, vehicle_id: VEHICLE_ID, started_at: mine[0].started_at, ended_at: mine[mine.length - 1].ended_at, miles, drive_ids: t.drive_ids, charge_ids: t.charge_ids, fast_sessions: 1, kwh_used: miles / 2.4, kwh_added: 66, cost: 29, estimated_share: 0, unpriced_sessions: 0, efficiency_mi_per_kwh: 2.4 };
  return {
    version: 1, tz: "UTC", currency: "USD", in_progress: false, charging_min: 42, fast_min: 42, trip, directions: {}, insights: [], trouble: [], ...(t.own ? { own: { missing_drives: 0, missing_charges: 0, gaps: false } } : {}),
    days: dates.map((date) => ({ date, drive_ids: mine.filter((a) => a.kind === "drive" && a.date === date).map((a) => a.id), charge_ids: mine.filter((a) => a.kind === "charge" && a.date === date).map((a) => a.id), miles, kwh_used: 1, kwh_added: 0, efficiency_mi_per_kwh: null, charging_min: 0, fast_min: 0, cost: 0, estimated_cost: 0, unpriced_sessions: 0, start_soc: null, end_soc: null, plan_status: "none", plans: [] })),
    ...extra,
  };
}

async function setup(page: Page, o: { trips?: Trip[]; keys?: string[]; list?: object[]; extra?: object; refuse?: { status: number; body: unknown }; listFails?: () => boolean; freeFrom?: string } = {}) {
  await page.addInitScript(() => localStorage.setItem("rivolt.period", JSON.stringify({ kind: "custom", offset: 0, from: "2026-10-01", to: "2026-10-31" }))); // the made-up trips' month
  await stubApi(page, { designPreview: o.keys ?? ["whole_trip", "own_trips"] });
  const newest = [...((o.list ?? LIST) as typeof LIST)].reverse().find((a) => a.kind === "drive");
  await page.route(/\/api\/(drives|charges)\?/, (r) => r.fulfill(j(/\/drives\?limit=50&slim=1$/.test(r.request().url()) && newest ? [{ ID: newest.id, VehicleID: newest.vehicle_id, StartedAt: newest.started_at, EndedAt: newest.ended_at }] : [])));
  const trips = [...(o.trips ?? [AUTO])];
  const calls: { method: string; path: string; body: { title: string; drive_ids: string[]; charge_ids: string[] } | null }[] = [];
  let refuse = o.refuse;
  await page.route(/\/api\/ledger\/(trips|activities)/, (r) => {
    const q = r.request(), u = new URL(q.url()), id = decodeURIComponent(u.pathname.split("/")[4] ?? "");
    if (q.method() !== "GET") calls.push({ method: q.method(), path: u.pathname, body: q.postDataJSON() });
    if (u.pathname.endsWith("/activities") && o.listFails?.()) return r.fulfill(j({ error: "down" }, 503));
    if (u.pathname.endsWith("/activities") && o.freeFrom && u.searchParams.get("from")! < o.freeFrom) return r.fulfill(j({ error: "outside_free_window", free_days: 92, free_from: o.freeFrom }, 402));
    if (u.pathname.endsWith("/activities")) return r.fulfill(j({ activities: (o.list ?? LIST).filter((a) => { const d = (a as { date: string }).date; return d >= u.searchParams.get("from")! && d <= u.searchParams.get("to")!; }) }));
    const at = trips.findIndex((t) => t.trip_id === id);
    const mine = trips.find((t) => t.own);
    if (q.method() === "GET" && id === AUTO.trip_id && at < 0 && mine) return r.fulfill(j(page_(AUTO, { replaced_by: { trip_id: mine.trip_id } })));
    if (q.method() === "GET") return r.fulfill(!id ? j({ version: 1, tz: "UTC", currency: "USD", trips: trips.map((t) => page_(t, {}, (o.list ?? LIST) as typeof LIST).trip) }) : at < 0 ? j({ error: "not found" }, 404) : j(page_(trips[at], o.extra, (o.list ?? LIST) as typeof LIST)));
    if (refuse) { const x = refuse; refuse = undefined; return r.fulfill(j(x.body, x.status)); }
    if (q.method() === "DELETE") { trips.splice(at, 1, AUTO); return r.fulfill({ status: 204 }); }
    const t = { trip_id: id || "own_new", own: true, ...q.postDataJSON() } as Trip;
    trips.splice(0, trips.length, t);
    return r.fulfill(j({ trip_id: t.trip_id }, id ? 200 : 201));
  });
  return calls;
}
const days = async (page: Page, first: string, last: string) => { await page.getByTestId("trip-first").fill(first); await page.getByTestId("trip-last").fill(last); };
const onDay = (page: Page, d: string) => page.locator(`[data-pick-day="${d}"]`);

test("a trip is made from the days between two dates, without what doesn't belong", async ({ page }) => {
  const calls = await setup(page, { trips: [] });
  await page.goto("/activity?f=trips");
  await expect(page.getByTestId("road-trips-none")).toContainText("you can make your own");
  await page.getByRole("link", { name: "New trip" }).click();
  await expect(page.getByTestId("trip-save")).toBeDisabled();
  await expect(page.getByText("choose the first and last day")).toBeVisible();
  await page.getByTestId("trip-title").fill("Two days north");
  await days(page, "2026-10-03", "2026-10-05");
  await expect(page.getByTestId("trip-picked")).toHaveText("4 drives, 2 charges, 2 failed plug-ins · 272 mi");
  // Another trip has the first drive of the 5th: it is named, and can't be ticked.
  await expect(onDay(page, "2026-10-05").getByRole("checkbox").first()).toBeDisabled();
  await expect(onDay(page, "2026-10-05").getByRole("link", { name: "Lake again" })).toHaveAttribute("href", "/activity/trips/own_lake");
  await expect(onDay(page, "2026-10-03")).toContainText("2 failed plug-ins, Example Charging Pine Hollow");
  await expect(onDay(page, "2026-10-03")).toContainText("Drive to the Lake Foo area");
  await page.getByRole("checkbox", { name: /Everything on .*Oct 5/ }).uncheck();
  await onDay(page, "2026-10-04").getByRole("checkbox", { name: /Away charge/ }).uncheck();
  await expect(page.getByTestId("trip-picked")).toHaveText("3 drives, 1 charge, 2 failed plug-ins · 258 mi");
  await page.getByTestId("trip-save").click();
  await expect(page).toHaveURL(/\/activity\/trips\/own_new$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Two days north");
  expect(await page.evaluate(() => window.scrollY)).toBe(0); // Save is under a long list: the trip opens at its top
  expect(calls).toEqual([{ method: "POST", path: "/api/ledger/trips", body: { title: "Two days north", drive_ids: ["d1", "d2", "d3"], charge_ids: ["f1", "f2", "c1"] } }]);
  await page.getByRole("link", { name: "Back to Activity" }).click();
  await expect(page).toHaveURL(/\/activity\?f=trips$/);
});

test("a trip opened from Trips leads back there after a change, and after one given up", async ({ page }) => {
  await setup(page);
  for (const button of ["Cancel", "Save trip"]) {
    await page.goto("/activity?f=trips");
    await page.getByTestId("road-trips").getByRole("link").first().click();
    await page.getByTestId("trip-edit").click();
    await page.getByRole(button === "Cancel" ? "link" : "button", { name: button }).click();
    await page.getByRole("link", { name: "Back to Activity" }).click();
    await expect(page).toHaveURL(/\/activity\?f=trips$/);
  }
});

test("before any days are chosen the latest days are listed, and a trip can be made from them", async ({ page }) => {
  const calls = await setup(page, { trips: [], list: [act("drive", "old", "2026-08-01T10:00:00Z", 30, { miles: 12 }), ...LIST] });
  await page.goto("/activity/trips/new");
  await expect(page.locator("[data-pick-day]")).toHaveCount(3);
  expect(await page.locator("[data-pick-day]").evaluateAll((e) => e.map((x) => (x as HTMLElement).dataset.pickDay))).toEqual(["2026-10-05", "2026-10-04", "2026-10-03"]);
  await expect(page.locator("[data-pick-day] input:checked")).toHaveCount(0);
  await expect(page.getByTestId("trip-picked")).toHaveText("Nothing ticked");
  await onDay(page, "2026-10-04").getByRole("checkbox", { name: /Drive/ }).check();
  await page.getByRole("checkbox", { name: /Everything on .*Oct 3/ }).check();
  await page.getByRole("checkbox", { name: /Everything on .*Oct 3/ }).uncheck();
  await onDay(page, "2026-10-03").getByRole("checkbox", { name: /Lake Foo/ }).check();
  await page.getByTestId("trip-save").click();
  await expect(page).toHaveURL(/own_new$/);
  expect(calls[0].body).toEqual({ title: "", drive_ids: ["d2", "d3"], charge_ids: [] });
});

test("an account without drives is told so", async ({ page }) => {
  await setup(page, { trips: [], list: [] });
  await page.goto("/activity/trips/new");
  await expect(page.getByTestId("trip-no-drives")).toContainText("There are no drives to pick yet.");
});

test("a free account's list and calendar begin where its history does", async ({ page }) => {
  await setup(page, { trips: [], freeFrom: "2026-10-04" });
  await page.goto("/activity/trips/new");
  await expect(page.locator("[data-pick-day]")).toHaveCount(2); // two weeks back would be refused
  await page.getByTestId("trip-first").click();
  await expect(page.locator("[data-marked]")).toHaveText(["4", "5"]);
});

test("a free account whose drives are all older is told they are kept", async ({ page }) => {
  await setup(page, { trips: [], list: [], freeFrom: "2025-10-01" }); // a year's window
  await page.goto("/activity/trips/new");
  await expect(page.getByTestId("trip-no-drives")).toHaveText(/no drives to pick since October 1, 2025.*Any older ones are kept, and Pro shows them\./);
});

test("a day chosen with the keyboard stays, also when Last day was cleared", async ({ page }) => {
  await setup(page);
  await page.goto("/activity/trips/new");
  await days(page, "2026-10-03", "2026-10-04");
  await page.getByTestId("trip-last").click();
  await page.getByTestId("trip-last").fill("");
  await page.locator('[data-day="2026-10-05"]').focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-05");
  await page.keyboard.press("Tab"); // out of the field's parts, if it has any left
  await page.getByTestId("trip-first").click({ button: "right" });
  await expect(page.getByRole("dialog", { name: /First day/ })).toHaveCount(0);
});

test("a click on the date opens a calendar, and the days are chosen in it @webkit", async ({ page }) => {
  await setup(page);
  await page.goto("/activity/trips/new");
  const cal = page.getByRole("dialog", { name: /calendar/ });
  const field = async (id: string) => { const b = (await page.getByTestId(id).boundingBox())!; return { at: (x: number) => page.mouse.click(b.x + b.width * x, b.y + b.height / 2) }; };
  for (const x of [0.1, 0.5, 0.95]) { // on the text, on the empty part and on the icon
    await (await field("trip-first")).at(x);
    await expect(cal).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(cal).toHaveCount(0);
  }
  await (await field("trip-first")).at(0.1);
  await expect(cal).toContainText("October 2026"); // the month of the latest drive
  await expect(cal.locator("[data-marked]")).toHaveText(["3", "4", "5"]);
  await cal.getByRole("button", { name: "Previous month" }).click();
  await expect(cal).toContainText("September 2026");
  await cal.getByRole("button", { name: "Next month" }).click();
  await cal.locator('[data-day="2026-10-03"]').click();
  await expect(cal).toHaveCount(0);
  await expect(page.getByTestId("trip-first")).toHaveValue("2026-10-03");
  await (await field("trip-last")).at(0.1);
  await expect(cal.locator('[data-day="2026-10-02"]')).toBeDisabled(); // before the first day
  await cal.locator('[data-day="2026-10-05"]').click();
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-05");
  await expect(page.getByTestId("trip-picked")).toHaveText("4 drives, 2 charges, 2 failed plug-ins · 272 mi");
  await (await field("trip-last")).at(0.1);
  await page.getByRole("heading", { level: 1 }).click(); // a click elsewhere closes it
  await expect(cal).toHaveCount(0);
});

test("an automatic trip is changed into the user's own, and deleting that brings it back", async ({ page }) => {
  const calls = await setup(page);
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByTestId("trip-delete")).toHaveCount(0);
  await page.getByTestId("trip-edit").click();
  await expect(page.getByText("Saving makes your own version")).toBeVisible();
  await expect(page.getByTestId("trip-first")).toHaveValue("2026-10-03");
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-04");
  await expect(page.getByTestId("trip-picked")).toHaveText("3 drives, 2 charges, 2 failed plug-ins · 258 mi");
  await page.getByTestId("trip-last").fill("2026-10-05"); // the added day comes ticked
  await expect(page.getByTestId("trip-picked")).toHaveText("4 drives, 2 charges, 2 failed plug-ins · 272 mi");
  await onDay(page, "2026-10-04").getByRole("checkbox", { name: /Drive/ }).uncheck();
  const seen: string[] = [];
  page.on("framenavigated", (f) => seen.push(new URL(f.url()).pathname));
  await page.getByTestId("trip-save").click();
  await expect(page).toHaveURL(/own_new$/);
  expect(seen).not.toContain("/activity/trips/own_new/edit"); // straight to the trip, not through a second edit screen
  // What was left out stays out when it is opened again.
  await page.getByTestId("trip-edit").click();
  await expect(onDay(page, "2026-10-04").getByRole("checkbox", { name: /Drive/ })).not.toBeChecked();
  await expect(onDay(page, "2026-10-04").getByRole("checkbox", { name: /Away charge/ })).toBeChecked();
  await page.getByTestId("trip-title").fill("North");
  await page.getByTestId("trip-save").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("North");
  expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /api/ledger/trips", "PUT /api/ledger/trips/own_new"]);
  await page.getByTestId("trip-delete").click();
  await expect(page.getByRole("alertdialog")).toContainText("Your drives and charges stay.");
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.getByTestId("trip-delete").click();
  await page.getByTestId("trip-delete-yes").click();
  await expect(page).toHaveURL(/\/activity\?f=trips$/);
  await expect(page.getByTestId("road-trips").getByRole("link")).toHaveAttribute("href", "/activity/trips/trip_d1");
});

test("a save that is refused says which trip has the activities, and keeps the choice", async ({ page }) => {
  await setup(page, { refuse: { status: 409, body: { error: "in_another_trip", trip: LAKE, drive_ids: ["d5"], charge_ids: [] } } });
  await page.goto("/activity/trips/new");
  await days(page, "2026-10-03", "2026-10-03");
  await page.getByTestId("trip-title").fill("Kept");
  await page.getByTestId("trip-save").click();
  await expect(page.getByRole("alert")).toContainText("in another trip now: Lake again");
  await expect(page.getByTestId("trip-title")).toHaveValue("Kept");
  await expect(page.getByTestId("trip-picked")).toHaveText("2 drives, 1 charge, 2 failed plug-ins · 249 mi");
});

test("typing the days changes neither day by itself", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Playwright's WebKit doesn't take typed dates");
  await setup(page);
  await page.goto("/activity/trips/new");
  await page.getByTestId("trip-first").click();
  await page.keyboard.type("10032026"); // to whatever has the focus, as a person types
  await page.getByTestId("trip-last").click({ position: { x: 20, y: 20 } }); // on the month: a click there is lost when the value changes under it
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-03");
  await page.keyboard.type("10052026");
  await expect(page.getByTestId("trip-first")).toHaveValue("2026-10-03");
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-05");
  await expect(page.getByTestId("trip-picked")).toContainText("4 drives");
  // And with Tab from one to the other, on a new page.
  await page.reload();
  await page.getByTestId("trip-first").click();
  await page.keyboard.type("10032026");
  while (await page.getByTestId("trip-first").evaluate((e) => e === document.activeElement)) await page.keyboard.press("Tab");
  await page.keyboard.type("10042026");
  await expect(page.getByTestId("trip-first")).toHaveValue("2026-10-03");
  await expect(page.getByTestId("trip-last")).toHaveValue("2026-10-04");
});

test("nothing is saved while the list can't be shown", async ({ page }) => {
  let down = false;
  await setup(page, { refuse: { status: 409, body: { error: "in_another_trip", trip: LAKE, drive_ids: ["d1"], charge_ids: [] } }, listFails: () => down });
  await page.goto("/activity/trips/new");
  await days(page, "2026-10-03", "2026-10-03");
  await expect(page.getByTestId("trip-save")).toBeEnabled();
  down = true;
  await page.getByTestId("trip-save").click();
  await expect(page.getByText("Couldn't load your drives and charges")).toBeVisible();
  await expect(page.getByTestId("trip-save")).toBeDisabled();
  down = false;
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("trip-save")).toBeEnabled();
});

test("more than 366 days is said in plain words, and nothing is asked", async ({ page }) => {
  await setup(page);
  await page.goto("/activity/trips/new");
  await days(page, "2025-06-01", "2026-06-30");
  await expect(page.getByText("A trip can cover at most 366 days.")).toBeVisible();
  await expect(page.getByTestId("trip-save")).toBeDisabled();
});

test("on a phone the save bar is one row: what is ticked beside Cancel and Save trip", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await setup(page, { list: LIST.filter((a) => a.id[0] !== "f") });
  await page.goto("/activity/trips/new");
  await days(page, "2026-10-03", "2026-10-04");
  const text = page.getByTestId("trip-picked"), save = page.getByTestId("trip-save");
  await expect(text).toHaveText("3 drives, 2 charges · 258 mi");
  const t = (await text.boundingBox())!, c = (await page.getByRole("link", { name: "Cancel" }).boundingBox())!, s = (await save.boundingBox())!;
  expect(t.x + t.width).toBeLessThanOrEqual(c.x);
  expect(t.height).toBeLessThanOrEqual(s.height); // two lines of text at most, no taller than the buttons
  expect(Math.abs(t.y + t.height / 2 - (s.y + s.height / 2))).toBeLessThan(2);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "save-bar-phone.png") });
});

// iPhone Safari looks for the bar in its old place after the keyboard closes until the bar is laid out again (usePinnedBar). Chromium doesn't have
// the fault, so this only checks that the bar is moved for a moment and then stands where it stood; the touch itself is tried on the simulator.
test("the save bar is laid out again when the phone's keyboard closes", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await setup(page);
  await page.goto("/activity/trips/new");
  const save = page.getByTestId("trip-save");
  await expect(page.locator("[data-pick-day]")).toHaveCount(3); // until the list is in, the page is short and the bar stands higher
  const at = (await save.boundingBox())!.y;
  const seen = await save.evaluate(async (e) => {
    const bar = e.closest<HTMLElement>(".sticky")!, vv = window.visualViewport!, full = vv.height, out: string[] = [];
    const to = (h: number) => { Object.defineProperty(vv, "height", { value: h, configurable: true }); vv.dispatchEvent(new Event("resize")); out.push(getComputedStyle(bar).bottom); };
    to(full - 60); to(full); to(full - 300); to(full); // Safari's own bars, then the keyboard
    await new Promise((r) => setTimeout(r, 200));
    return [...out, getComputedStyle(bar).bottom];
  });
  expect(seen).toEqual(["56px", "56px", "56px", "57px", "56px"]);
  expect((await save.boundingBox())!.y).toBe(at);
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });
  // iPhone Safari zooms in on a field under 16 px and stays there: the page is then cut off on the right.
  test("every field is large enough that iPhone Safari doesn't zoom in", async ({ page }) => {
    await setup(page, { trips: [{ ...AUTO, trip_id: "own_a", title: "Lake", own: true }] });
    const sizes = () => page.locator("main").locator("input:not([type=checkbox]), select").evaluateAll((e) => e.map((x) => parseFloat(getComputedStyle(x).fontSize)));
    await page.goto("/activity/trips/new");
    await expect(page.getByTestId("trip-title")).toBeVisible();
    expect(await sizes()).toEqual([16, 16, 16]);
    await page.goto("/activity/trips/own_a");
    await page.getByRole("button", { name: "Rename" }).click();
    await expect(page.locator("main").getByRole("textbox")).toBeVisible();
    expect(await sizes()).toEqual([16]);
  });
});

test("with two vehicles in these days, one is chosen", async ({ page }) => {
  const calls = await setup(page, { list: [...LIST.slice(0, 5), { ...act("drive", "x1", "2026-10-03T10:00:00Z", 30, { miles: 11 }), vehicle_id: "veh-sample-2" }] });
  await page.goto("/activity/trips/new");
  await days(page, "2026-10-03", "2026-10-03");
  await expect(page.getByTestId("trip-picked")).toHaveText("2 drives, 1 charge, 2 failed plug-ins · 249 mi");
  await page.getByTestId("trip-truck").selectOption("veh-sample-2");
  await expect(page.getByTestId("trip-picked")).toHaveText("1 drive, 0 charges · 11 mi");
  await page.getByTestId("trip-save").click();
  await expect.poll(() => calls[0]?.body?.drive_ids).toEqual(["x1"]);
  await expect(page).toHaveURL(/\/activity\/trips\/own_new$/); // the saved trip opens, so its own request is answered too
});

test("activities that are gone are said on the trip and before it is saved", async ({ page }) => {
  await setup(page, { trips: [{ ...AUTO, trip_id: "own_a", own: true }], extra: { own: { missing_drives: 1, missing_charges: 2, gaps: true } } });
  await page.goto("/activity/trips/own_a");
  await expect(page.getByTestId("trip-missing")).toHaveText("1 drive and 2 charges of this trip are no longer in your history, so the figures leave them out.");
  await page.getByTestId("trip-edit").click();
  await expect(page.getByText("3 activities of this trip are no longer in your history. Saving takes them out of the trip.")).toBeVisible();
});

test("an automatic trip that was replaced points to the user's own", async ({ page }) => {
  await setup(page, { extra: { replaced_by: LAKE } });
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByTestId("trip-replaced").getByRole("link")).toHaveAttribute("href", "/activity/trips/own_lake");
  await expect(page.getByTestId("trip-edit")).toHaveCount(0);
});

test("with the key off nothing of it shows", async ({ page }) => {
  await setup(page, { keys: ["whole_trip"] });
  await page.goto("/activity?f=trips");
  await expect(page.getByTestId("road-trips")).toBeVisible();
  await expect(page.getByRole("link", { name: "New trip" })).toHaveCount(0);
  await page.goto("/activity/trips/trip_d1");
  await expect(page.getByTestId("trip-totals")).toBeVisible();
  await expect(page.getByTestId("trip-edit")).toHaveCount(0);
  for (const path of ["new", "trip_d1/edit"]) {
    await page.goto("/activity/trips/" + path);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  }
});

for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const) {
  for (const scheme of ["dark", "light"] as const) {
    test(`stills, ${name} ${scheme}`, async ({ page }) => {
      test.skip(!SHOTS, "SHOTS_DIR not set");
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme });
      const shot = (n: string) => page.screenshot({ path: path.join(SHOTS!, `${n}-${name}-${scheme}.png`) });
      await setup(page);
      await page.goto("/activity?f=trips");
      await expect(page.getByTestId("road-trips")).toBeVisible();
      await shot("activity");
      await page.getByRole("link", { name: "New trip" }).click();
      await expect(page.locator("[data-pick-day]").first()).toBeVisible();
      await shot("picker-recent");
      await page.getByTestId("trip-first").click();
      await expect(page.locator("[data-marked]").first()).toBeVisible();
      await shot("picker-calendar");
      await page.keyboard.press("Escape");
      await page.getByTestId("trip-title").fill("Two days north");
      await days(page, "2026-10-03", "2026-10-05");
      await onDay(page, "2026-10-04").getByRole("checkbox", { name: /Away charge/ }).uncheck();
      await page.setViewportSize({ width: size.width, height: name === "phone" ? 1180 : 1020 }); // all of it in one still
      await page.evaluate(() => window.scrollTo(0, 0));
      await shot("picker");
      await page.setViewportSize(size);
      await page.getByTestId("trip-save").click();
      await page.getByTestId("trip-delete").click();
      await shot("trip-delete");
    });
  }
}
