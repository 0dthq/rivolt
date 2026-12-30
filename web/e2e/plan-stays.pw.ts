import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";
import { quiet } from "./settle";

// Planning a trip again: the plan on screen stays whole, card and map, with its own names, times and route, until the new one is there. Never the
// old route with the new places. For one day and several, just made and opened from Saved.
type Pt = { label: string; lat: number; lon: number };
const P = (label: string, lat: number, lon: number): Pt => ({ label, lat, lon });
const [A, B, C, D] = [P("Alphaville", 39.74, -104.99), P("Bravotown", 40.8, -101), P("Charlieburg", 41.2, -96), P("Deltaport", 41.88, -87.63)];
const NOW = "2026-11-17T18:42:00Z";
const LEAVES = "2026-11-18T15:00:00Z"; // 8:00 where Alphaville is
type Stop = { latitude: number; longitude: number };

// The sample plan with its ends where it was asked to go.
const planFor = (from: Stop, to: Stop) => {
  const [route] = DEMO_PLAN.Routes;
  const w = route.Waypoints;
  const move = (x: (typeof w)[number], p: Stop) => ({ ...x, Latitude: p.latitude, Longitude: p.longitude });
  return { ...DEMO_PLAN, start_tz: "America/Denver", destination_tz: "America/Chicago", depart_at: LEAVES, Routes: [{ ...route, Waypoints: [{ ...move(w[0], from), DepartureTimeUTC: LEAVES }, ...w.slice(1, -1), move(w[w.length - 1], to)] }] };
};
const at = (p: Pt): Stop => ({ latitude: p.lat, longitude: p.lon });
const named = (p: Pt) => ({ ...at(p), label: p.label });
const day = (index: number, from: Pt, to: Pt, last: boolean) => ({
  index, plan: planFor(at(from), at(to)), depart_at: LEAVES, arrive_at: "2026-11-18T22:00:00Z", start_tz: "America/Denver", end_tz: "America/Chicago", start: named(from), end: named(to),
  departure_soc: 80, arrival_soc: 24, destination_reached: true, soc_below_limit: false,
  ...(last ? {} : { overnight: { name: to.label, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80 } }),
});
const daysFor = (ps: Pt[]) => ({ days: ps.slice(1).map((p, i) => day(i + 1, ps[i], p, i === ps.length - 2)), total: { distance_meters: 1_500_000, drive_duration_sec: 50_000, charging_duration_sec: 3_000 } });

const go = (page: Page) => page.locator("[data-plan-submit] button[type=submit]");
const reason = (page: Page) => page.locator("[data-plan-submit-error]");
const edit = async (page: Page) => {
  await expect(async () => {
    if (await go(page).isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 });
    await expect(go(page)).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
};

async function open(page: Page, days: 1 | 3, made: "just made" | "opened from Saved" | "never planned", keys: string[] = ["plan_v2"]) {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.clock.setFixedTime(new Date(NOW));
  await stubApi(page, { designPreview: keys });
  // answer: what the planner does next; let(): ends the wait.
  const net = { answer: "plan" as "plan" | "fail" | "part" | "wait", let: () => {}, asked: 0, sent: [] as { stops: { name: string; lat: number }[] }[] };
  const nights = days === 3 ? [B, C] : [];
  const old = days === 1 ? planFor(at(A), at(D)) : { kind: "multiday", request: { start_at: LEAVES, tz: "America/Chicago", origin: A, days: [{ end: B, overnight: {} }, { end: C, overnight: {} }, { end: D }] }, ...daysFor([A, B, C, D]) };
  const inputs = { origin: A, destination: D, extra_stops: nights, overnight_flags: nights.map(() => true), departure_at: "2026-11-18T09:00", departure_local: "2026-11-18T08:00", departure_tz: "America/Denver" };
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: { lon: number }[] }).points.map((p) => (p.lon === D.lon ? "America/Chicago" : "America/Denver")) } }));
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: NOW, updated_at: NOW, inputs, plan: made === "never planned" ? undefined : old }] }));
  await page.route("**/api/service/enabled", (r) => r.fulfill({ json: { prep: false, tracker: false, send_to_truck: true } }));
  await page.route("**/api/send-to-truck/**", (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ json: { can_send: true, reason: "" } });
    net.sent.push(r.request().postDataJSON());
    return r.fulfill({ json: { result: "sent" } });
  });
  await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ id: "o1", rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S" }] } }));
  await page.route(/\/api\/trips\/plan(-multiday)?$/, async (r) => {
    net.asked++;
    if (net.answer === "wait") await new Promise<void>((ok) => (net.let = ok));
    if (net.answer === "fail") return r.fulfill({ status: 502, json: { error: "x" } });
    const q = r.request().postDataJSON() as { waypoints?: Stop[]; origin: Pt; days: { end: Pt }[] };
    // Answered with 200, but a day of it, or all of it, could not be planned.
    if (net.answer === "part") return r.fulfill({ json: q.waypoints ? { ...DEMO_PLAN, Routes: [] } : { ...daysFor([q.origin, q.days[0].end]), failed_day: 2, error: "day 2 could not be planned", error_reason: "No charger in range." } });
    return r.fulfill({ json: q.waypoints ? planFor(q.waypoints[0], q.waypoints[q.waypoints.length - 1]) : daysFor([q.origin, ...q.days.map((d) => d.end)]) });
  });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name: /Way back/ }).first().click();
  if (made === "never planned") return net;
  await expect(card(page).first()).toBeVisible();
  if (made === "just made") {
    await expect(page.getByText(/Showing saved snapshot/)).toBeVisible();
    await edit(page);
    await go(page).click();
    await expect(page.getByText(/Showing saved snapshot/)).toHaveCount(0);
  }
  await expect(card(page)).toHaveCount(days);
  await expect(page.locator("[data-map-drawn]:not([data-map-drawn='0'])")).toHaveCount(days, { timeout: 15000 }); // three maps on a slow machine
  // Send to truck comes with an answer of its own, into a day's card: what the card says is read after it.
  await expect(page.locator("[data-send-to-truck]").first().getByRole("button", { name: /^Send/ }).first()).toBeAttached();
  return net;
}
const card = (page: Page) => page.locator("[data-plan-timeline]");
// What the plan on screen says, and the maps themselves: a map that was taken away, or drawn anew for other places, is another canvas.
const remember = (page: Page) => page.evaluate(() => { (window as unknown as { maps: Element[] }).maps = [...document.querySelectorAll(".maplibregl-canvas")]; });
const sameMaps = (page: Page) => page.evaluate(() => {
  const was = (window as unknown as { maps: Element[] }).maps;
  const now = [...document.querySelectorAll(".maplibregl-canvas")];
  return was.length > 0 && was.length === now.length && was.every((m, i) => m === now[i]);
});
// What Send to truck answers inside a day's card is not the plan, and neither are the map's own notes, which come when it is drawn (the map: sameMaps).
const says = async (page: Page) => (await page.locator("[data-day-card], [data-plan-timeline]").evaluateAll((all) => all.map((e) => {
  const copy = e.cloneNode(true) as Element;
  copy.querySelectorAll("[data-trip-map]").forEach((m) => m.remove());
  return copy.textContent ?? "";
}))).map((t) => t.replace(/Rivian accepted the trip\..*$/, ""));
const inView = (page: Page, selector: string) => expect.poll(() => page.evaluate((s) => {
  const b = document.querySelector(s)?.getBoundingClientRect();
  const sheet = document.querySelector("[data-plan-sheet]")?.getBoundingClientRect().top ?? window.innerHeight;
  return !!b && b.height > 0 && b.top >= 0 && b.bottom <= Math.min(sheet, window.innerHeight) + 1;
}, selector)).toBe(true);

for (const days of [1, 3] as const) for (const made of ["just made", "opened from Saved"] as const) {
  const what = `${days === 1 ? "a trip of one day" : "a trip by days"}, ${made}`;

  test(`${what}: planned again with other places, it stays whole until the new one is there · @webkit`, async ({ page }) => {
    const net = await open(page, days, made);
    const was = await says(page);
    expect(was.join()).toContain("Alphaville");
    await remember(page);
    const whole = async () => {
      expect(await says(page)).toEqual(was);
      expect(await sameMaps(page)).toBe(true);
    };
    // Another way, another departure and, by days, one night less: all in the form only.
    await edit(page);
    await page.getByRole("button", { name: /swap/i }).click();
    await page.getByRole("button", { name: "+1h", exact: true }).click();
    if (days === 3) await page.getByRole("button", { name: "Remove night 2" }).click();
    await whole();

    net.answer = "fail";
    const before = net.asked;
    await go(page).click();
    await expect(reason(page)).toContainText("The planner isn't answering right now.");
    expect(net.asked).toBeGreaterThan(before);
    await whole();
    await inView(page, "[data-plan-submit-error]");
    const send = page.locator("[data-send-to-truck]").first();
    await send.getByRole("button", { name: "Send to truck" }).evaluate((b) => (b as HTMLElement).click()); // under the open form
    await send.getByRole("button", { name: "Send", exact: true }).evaluate((b) => (b as HTMLElement).click());
    await expect.poll(() => net.sent.length).toBe(1);
    expect(net.sent[0].stops[0]).toMatchObject({ name: "Alphaville", lat: A.lat });
    expect(net.sent[0].stops.at(-1)).toMatchObject(days === 1 ? { name: "Deltaport", lat: D.lat } : { name: "Bravotown", lat: B.lat });

    net.answer = "part";
    await go(page).click();
    await expect(reason(page)).toContainText(days === 1 ? "Rivian's planner didn't return a route." : "Day 2 couldn't be planned: No charger in range.");
    await whole();
    await inView(page, "[data-plan-submit-error]");

    net.answer = "wait";
    await go(page).click();
    await expect(go(page)).toBeDisabled();
    await expect(reason(page)).toHaveCount(0);
    await expect(page.locator("[data-send-to-truck]").first().getByRole("button", { name: /^Send/ }).first()).toBeDisabled();
    await whole();
    await inView(page, "[data-plan-submit]");
    net.answer = "plan";
    net.let();
    await expect(card(page).first()).toContainText("Deltaport");
    await expect(card(page)).toHaveCount(days === 1 ? 1 : 2);
    await expect.poll(() => sameMaps(page)).toBe(false); // the old plan names Deltaport too, so the lines above can pass before the new one is drawn
    expect((await says(page)).join()).not.toContain("Charlieburg");
    await expect(page.getByText(/Showing saved snapshot/)).toHaveCount(0);
    await expect(go(page)).toBeHidden(); // the form folds for the new plan
  });
}

for (const days of [1, 3] as const) test(`Re-plan now on a saved trip, ${days === 1 ? "one day" : "by days"}: the button that works and the reason are in view, the saved plan stays · @webkit`, async ({ page }) => {
  const net = await open(page, days, "opened from Saved");
  const was = await says(page);
  await remember(page);
  net.answer = "wait";
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect(go(page)).toBeDisabled();
  await inView(page, "[data-plan-submit]");
  net.answer = "fail";
  net.let();
  await expect(reason(page)).toBeVisible();
  await inView(page, "[data-plan-submit-error]");
  expect(await says(page)).toEqual(was);
  expect(await sameMaps(page)).toBe(true);
  await expect(page.getByText(/Showing saved snapshot/)).toBeVisible();
});

// The frame the page asks for to go to the Plan button can come before the form has unfolded (seen in WebKit on a busy machine: the button was still
// hidden, and the page never went to it). Forced here: that frame runs at once.
test("Re-plan now: a frame that comes before the form has unfolded still takes the page to the Plan button · @webkit", async ({ page }) => {
  const net = await open(page, 1, "opened from Saved");
  net.answer = "wait";
  await page.evaluate(() => {
    const own = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => {
      if (document.body.dataset.forced || !String(cb).includes("data-plan-submit")) return own(cb);
      document.body.dataset.forced = "true";
      queueMicrotask(() => cb(performance.now()));
      return 0;
    };
  });
  await page.getByRole("button", { name: "Re-plan now" }).click();
  await expect(go(page)).toBeDisabled();
  await expect(page.locator("body")).toHaveAttribute("data-forced", "true");
  await inView(page, "[data-plan-submit]");
});

// The page goes to the Plan button while it plans. A plan that comes as it gets there, or before, still folds the form and ends with the map under the
// top bar, and the page does not move on. Often the button is in view as soon as the form is open, and the page stands still: the end is the same, so a
// move that does not come is waited for only a moment.
for (const days of [1, 3] as const) for (const when of ["at once", "as the page goes to the button", "after it got there"] as const) test(`Re-plan now, ${days === 1 ? "one day" : "by days"}: a plan that arrives ${when} ends folded, with the map under the top bar · @webkit`, async ({ page }) => {
  const net = await open(page, days, "opened from Saved");
  await page.setViewportSize({ width: 393, height: 659 }); // Safari with its bars: here the page glides more often
  await remember(page);
  net.answer = when === "after it got there" ? "wait" : "plan";
  if (when === "as the page goes to the button") await page.evaluate(() => {
    // The page has the answer already and gets it in the same moment the page is sent to the button.
    const own = window.fetch.bind(window), jump = Element.prototype.scrollIntoView;
    const begun = new Promise<void>((ok) => { Element.prototype.scrollIntoView = function (o) { jump.call(this, o); ok(); }; setTimeout(ok, 1000); });
    window.fetch = async (...a) => {
      const r = await own(...a);
      if (!/\/api\/trips\/plan(-multiday)?$/.test(r.url)) return r;
      const text = await r.text();
      await begun;
      return new Response(text, { status: r.status, headers: r.headers });
    };
  });
  const from = await page.evaluate(() => window.scrollY);
  await page.getByRole("button", { name: "Re-plan now" }).evaluate((b) => (b as HTMLElement).click());
  if (when === "after it got there") {
    await page.waitForFunction((y) => window.scrollY !== y, from, { polling: "raf", timeout: 1000 }).catch(() => {});
    net.answer = "plan";
    net.let();
  }
  await expect(page.getByText(/Showing saved snapshot/)).toHaveCount(0);
  await expect(go(page)).toBeHidden();
  await expect.poll(() => sameMaps(page)).toBe(false);
  const gap = () => page.evaluate(() => Math.round(document.querySelector("[data-plan-bar]")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  await expect.poll(gap).toBe(8);
  await quiet(page, { stillFor: 600 });
  expect(await gap()).toBe(8);
});

// A wide screen: the page goes down to the Plan button while it plans, and the form folds when the days arrive. It must not stay that far down,
// inside Day 1: it rests where it was when Re-plan now was pressed, with the trip's title and Edit in sight.
for (const when of ["at once", "after it got there"] as const) test(`Re-plan now on a wide screen, by days: a plan that arrives ${when} leaves the page where it was · @webkit`, async ({ page }) => {
  const net = await open(page, 3, "opened from Saved");
  await page.setViewportSize({ width: 1440, height: 900 });
  await remember(page);
  net.answer = when === "at once" ? "plan" : "wait";
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  const before = await page.evaluate(() => window.scrollY);
  await page.getByRole("button", { name: "Re-plan now" }).click();
  if (net.answer === "wait") {
    await inView(page, "[data-plan-submit]");
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(before); // else this shows nothing
    net.answer = "plan";
    net.let();
  }
  await expect(page.getByText(/Showing saved snapshot/)).toHaveCount(0);
  await expect(go(page)).toBeHidden();
  await expect.poll(() => sameMaps(page)).toBe(false);
  await expect(card(page)).toHaveCount(3);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
  await quiet(page, { stillFor: 1200 }); // past the second in which the page is still looked after
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
  await expect(page.locator("[data-plan-edit]")).toBeInViewport({ ratio: 1 });
});

// The first plan of a trip by days: there was no result to rest on, and the new one is shown from its start.
test("a first plan on a wide screen, by days, is in sight from its start · @webkit", async ({ page }) => {
  await open(page, 3, "never planned");
  await page.setViewportSize({ width: 1440, height: 900 });
  await edit(page);
  await go(page).click();
  await expect(card(page)).toHaveCount(3);
  await quiet(page, { stillFor: 1200 });
  await expect(page.locator("[data-plan-edit]")).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/^3-day trip:/)).toBeInViewport();
});

// Without plan_v2 (self-hosted, and the way back) a wide screen's form stays open over the result, far above it: the new days are brought into view.
test("planned again from the form on a wide screen without plan_v2, by days, ends at the new days · @webkit", async ({ page }) => {
  await open(page, 3, "just made", []);
  await page.setViewportSize({ width: 1440, height: 900 });
  await remember(page);
  // Pressed with the button low on the screen and the result under it, out of sight: the page must not stay there.
  const low = () => go(page).evaluate((b) => { window.scrollTo({ top: window.scrollY + b.getBoundingClientRect().bottom - window.innerHeight + 4, behavior: "instant" }); });
  await expect(async () => {
    await low();
    await quiet(page, { stillFor: 300 });
    expect((await go(page).boundingBox())!.y).toBeGreaterThan(800);
  }).toPass();
  await go(page).click();
  await expect.poll(() => sameMaps(page)).toBe(false);
  await quiet(page, { stillFor: 1200 }); // where the page comes to rest is what is judged
  await expect(page.getByText(/^3-day trip:/)).toBeInViewport();
});
