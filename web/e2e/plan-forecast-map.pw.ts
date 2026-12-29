import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// The planner map's forecast radar (design key plan_forecast_map). Pro with the key on: the Radar button draws NOAA RRFS for an hour of the trip, with
// a scrubber (one step an hour, leave to arrive), the truck at that hour, and one plain line where the forecast does not reach. Free (402), key off,
// forecast feed down: the live radar as before / one line. FORECAST_SHOTS=<dir> also writes the stills.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };
const j = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

// Leaves 16:20Z, charges 16:40-17:05, arrives 20:28Z: the scrubber has steps 16:00 to 20:00 (five).
const T = (iso: string) => iso;
const TIMED = {
  ...DEMO_PLAN,
  Routes: DEMO_PLAN.Routes.map((r) => ({
    ...r,
    Waypoints: r.Waypoints.map((w, i) => ({
      ...w,
      ...(i === 0 ? { DepartureTimeUTC: T("2026-12-01T16:20:00Z") } : i === 1 ? { ArrivalTimeUTC: T("2026-12-01T16:40:00Z"), DepartureTimeUTC: T("2026-12-01T17:05:00Z") } : { ArrivalTimeUTC: T("2026-12-01T20:28:00Z") }),
    })),
  })),
};
const H0 = Date.parse("2026-12-01T16:00:00Z") / 1000;
// The forecast has hours 16:00, 17:00, 18:00 (fh 0 to 2): the 19:00 and 20:00 steps are past its horizon.
const HOURS = { cycle: "2026120112", credit: "NOAA RRFS", bounds: [-125, 21, -66, 53], hours: [0, 1, 2].map((fh) => ({ fh, valid_unix: H0 + fh * 3600 })), horizon_unix: H0 + 2 * 3600 };
const ME = { user_id: "u-sample", username: "sample@example.com", role: "user", onboarding_completed: true, billing_enabled: true, history_days: null, plan_trial_ends: null, plan_cancels_at: null, plan_grace_ends: null, plan_ended_at: null, plan_ended_source: null };

type Opts = { keys?: string[]; hours?: { status: number; body?: unknown }; view?: { width: number; height: number }; scheme?: "light" | "dark"; untimed?: boolean; flaky?: boolean; ai?: boolean };
async function open(page: Page, o: Opts = {}) {
  const keys = o.keys ?? ["plan_forecast_map"];
  const tiles: string[] = [];
  let frames = 0;
  let hoursCalls = 0;
  await stubApi(page, { designPreview: keys });
  await page.route("**/api/config", (r) =>
    r.fulfill(j({
      features: { trip_planner_enabled: true, landing_enabled: false, demo_enabled: false, signup_enabled: true, design_preview: keys },
      ...(o.ai ? { ai: { enabled: true } } : {}),
      tiles: { url: "/api/maps/tiles/us.pmtiles", chargers_url: "/api/maps/tiles/chargers.pmtiles", glyphs_url: "/api/maps/glyphs/{fontstack}/{range}.pbf", dem_url: "/api/maps/dem/{z}/{x}/{y}.png", dem_minzoom: 3, dem_maxzoom: 10, radar_url: "/api/maps/radar/{t}/{z}/{x}/{y}.png", radar_frame_url: "/api/maps/radar/frame", radar_minzoom: 3, radar_maxzoom: 9 },
      valhalla: { path: "/api/maps/valhalla" },
      impersonation: { disabled: true },
    })),
  );
  await page.route("**/api/auth/me", (r) => r.fulfill(j({ ...ME, plan: "pro", plan_source: "stripe", plan_period_end: "2026-12-20T00:00:00Z" })));
  await page.route("**/api/maps/radar/frame", (r) => { frames++; return r.fulfill(j({ frame_unix: Math.floor(Date.now() / 1000) - 300 })); });
  await page.route("**/api/maps/radar/*/*/*/*.png", (r) => r.fulfill({ status: 200, contentType: "image/png", body: PNG }));
  await page.route("**/api/maps/forecast-radar/hours", (r) => { hoursCalls++; const h = o.flaky && hoursCalls === 1 ? { status: 503, body: { reason: "feed_down" } } : (o.hours ?? { status: 200, body: HOURS }); return r.fulfill(j(h.body ?? { reason: "x" }, h.status)); });
  await page.route("**/api/maps/forecast-radar/*/*/*/*/*.png", (r) => { tiles.push(new URL(r.request().url()).pathname); return r.fulfill({ status: 200, contentType: "image/png", body: PNG }); });
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Old trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(o.untimed ? DEMO_PLAN : TIMED)));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await page.getByRole("tab", { name: "Planner" }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.getByText(/Sample Fast Charge, Barstow/).first()).toBeVisible();
  return { tiles, frames: () => frames, hoursCalls: () => hoursCalls };
}
const radarButton = (page: Page) => page.locator("[data-radar-chip]");
const slider = (page: Page) => page.locator("[data-forecast-slider]");
const setStep = async (page: Page, v: number) => {
  await slider(page).evaluate((el, n) => {
    const i = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(i, String(n));
    i.dispatchEvent(new Event("input", { bubbles: true }));
  }, v);
};

test("@webkit Pro with the key on: the forecast for the departure hour, a scrubber, the credit, no live radar", async ({ page }) => {
  const seen = await open(page);
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(slider(page)).toBeVisible();
  await expect(slider(page)).toHaveAttribute("max", "4");
  await expect(page.locator("[data-radar-label]")).toContainText("NOAA RRFS · Forecast for");
  await expect.poll(() => seen.tiles.find((t) => t.startsWith("/api/maps/forecast-radar/2026120112/0/"))).toBeTruthy();
  expect(seen.frames()).toBe(0);
  await expect(page.locator("[data-forecast-line]")).toHaveCount(0);
  await expect(page.locator("[data-forecast-truck]")).toHaveCount(1);
});

test("@webkit moving the scrubber asks for that hour once it settles, and a quick sweep does not ask for every hour", async ({ page }) => {
  const seen = await open(page);
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect.poll(() => seen.tiles.some((t) => t.includes("/2026120112/0/"))).toBe(true);
  // A sweep: both steps move inside the page 50 ms apart, so the next one comes before the scrubber has been still for 300 ms on any runner
  // (a gap measured from the test process was longer than that on a slow WebKit job).
  await slider(page).evaluate(async (el) => {
    const i = el as HTMLInputElement;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const n of [1, 2]) {
      set.call(i, String(n));
      i.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 50));
    }
  });
  await expect.poll(() => seen.tiles.some((t) => t.includes("/2026120112/2/"))).toBe(true);
  expect(seen.tiles.some((t) => t.includes("/2026120112/1/"))).toBe(false);
});

test("@webkit past the forecast's horizon: no layer, one plain line, the slider still moves", async ({ page }) => {
  const seen = await open(page);
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(slider(page)).toBeVisible();
  await setStep(page, 4);
  await expect(page.locator("[data-forecast-line]")).toHaveText("The forecast doesn't reach this hour.");
  // No picture for this hour: just the hour, no legend, credit or "Forecast for" under the line.
  await expect(page.locator("[data-radar-label]")).toHaveText(/^\d{1,2}\s?[ap]m$/i);
  await expect(page.locator("[data-radar-label] [data-strip-bar]")).toHaveCount(0);
  await page.waitForTimeout(800); // the scrubber has settled and the old hour's last tiles are in
  const before = seen.tiles.length;
  await page.waitForTimeout(800);
  expect(seen.tiles.length).toBe(before);
  expect(seen.tiles.every((t) => t.includes("/2026120112/0/"))).toBe(true); // nothing was ever asked for hour 3 or 4
  await setStep(page, 1);
  await expect(page.locator("[data-forecast-line]")).toHaveCount(0);
});

test("a theme flip replaces the map style: the forecast layer comes back", async ({ page }) => {
  const seen = await open(page);
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => seen.tiles.length).toBeGreaterThan(0);
  await page.waitForTimeout(800);
  const before = seen.tiles.length;
  await page.evaluate(() => {
    const r = document.documentElement;
    r.setAttribute("data-theme", r.getAttribute("data-theme") === "light" ? "dark" : "light");
  });
  await expect.poll(() => seen.tiles.length, { timeout: 8000 }).toBeGreaterThan(before); // the hour is asked for again on the new style
  await expect(page.locator("[data-radar-label]")).toContainText("NOAA RRFS · Forecast for");
});

test("a plan without times: no scrubber, no false line, the live radar as before", async ({ page }) => {
  const seen = await open(page, { untimed: true });
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(slider(page)).toHaveCount(0);
  await expect(page.locator("[data-forecast-line]")).toHaveCount(0);
  await expect(page.locator("[data-radar-label]")).toContainText("NOAA/NWS");
  expect(seen.tiles).toEqual([]);
});

test("a blip on the hours is asked again within a minute", async ({ page }) => {
  const seen = await open(page, { flaky: true });
  await expect(page.locator("[data-forecast-line]")).toHaveText("Forecast unavailable");
  // The page asks again 30 s after a blip (TripRouteMap). Its timers run on Playwright's clock (stubApi pins it), so
  // step past the wait instead of sitting through it.
  await page.clock.fastForward(31_000);
  await expect(slider(page)).toBeVisible();
  expect(seen.hoursCalls()).toBe(2);
});

test("@webkit a trip outside the forecast's grid: no layer, one plain line", async ({ page }) => {
  const seen = await open(page, { hours: { status: 200, body: { ...HOURS, bounds: [-10, 35, 30, 60] } } });
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(page.locator("[data-forecast-line]")).toHaveText("The forecast covers the contiguous US.");
  await expect(slider(page)).toBeVisible();
  await page.waitForTimeout(800);
  expect(seen.tiles).toEqual([]);
});

test("the forecast feed down: one plain line, never the live picture in its place", async ({ page }) => {
  const seen = await open(page, { hours: { status: 503, body: { reason: "feed_down" } } });
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(page.locator("[data-forecast-line]")).toHaveText("Forecast unavailable");
  await expect(slider(page)).toHaveCount(0);
  expect(seen.frames()).toBe(0);
});

test("free (402 pro_required): the live radar as before, nothing about a forecast", async ({ page }) => {
  const seen = await open(page, { hours: { status: 402, body: { error: "pro_required" } } });
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(page.locator("[data-radar-label]")).toContainText("NOAA/NWS");
  expect(seen.frames()).toBeGreaterThan(0);
  await expect(slider(page)).toHaveCount(0);
  await expect(page.locator("[data-forecast-line]")).toHaveCount(0);
  expect(seen.tiles).toEqual([]);
});

test("key off: the live radar as before, the forecast route is never asked", async ({ page }) => {
  const seen = await open(page, { keys: [] });
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
  await expect(page.locator("[data-radar-label]")).toContainText("NOAA/NWS");
  expect(seen.hoursCalls()).toBe(0);
  await expect(slider(page)).toHaveCount(0);
});

const SHOTS = process.env.FORECAST_SHOTS;
// The map is below the fold on a desktop page: a still of the map itself on desktop, the whole phone screen on a phone.
const shot = async (page: Page, path: string) => {
  if ((page.viewportSize()?.width ?? 0) >= 1024) await page.locator("[data-plan-area='map']").screenshot({ path });
  else await page.screenshot({ path });
};
for (const [name, view] of [["phone-393", { width: 393, height: 852 }], ["desktop-1440", { width: 1440, height: 900 }]] as const) {
  for (const scheme of ["light", "dark"] as const) {
    test(`stills ${name} ${scheme}`, async ({ browser }) => {
      test.skip(!SHOTS, "FORECAST_SHOTS not set");
      const ctx = await browser.newContext({ viewport: view, colorScheme: scheme });
      const page = await ctx.newPage();
      await open(page);
      await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true"); // the Trip planner settings start it on
      await expect(slider(page)).toBeVisible();
      await page.waitForTimeout(1200);
      fs.mkdirSync(SHOTS!, { recursive: true });
      await shot(page, `${SHOTS}/forecast-${name}-${scheme}.png`);
      await setStep(page, 4);
      await expect(page.locator("[data-forecast-line]")).toBeVisible();
      await shot(page, `${SHOTS}/forecast-${name}-${scheme}-past-horizon.png`);
      await ctx.close();
    });
  }
}

// The strip is part of the map: it was once fixed on the screen, and lay over whatever was there (the advice button, the form, the landscape menu) and
// took its taps. Real mouse clicks on the screen; no scrollIntoView, and no scroll at all where a person needs none.
// After a plan the page scrolls to its map, and keeps at it until a person touches, scrolls or types: wait for it to rest, then take over with a key.
const settle = async (page: Page) => {
  let last = -1;
  await expect.poll(async () => { const y = await page.evaluate(() => scrollY), same = y > 40 && y === last; last = y; return same; }, { intervals: [300] }).toBe(true);
  await page.keyboard.press("Shift");
};
const VIEWS = [{ width: 375, height: 667 }, { width: 393, height: 852 }];
const insideMap = (page: Page) =>
  page.evaluate(() => {
    const m = document.querySelector("[data-trip-map]")!.getBoundingClientRect();
    return Array.from(document.querySelectorAll("[data-trip-map] [data-radar-label], [data-trip-map] [data-forecast-row]")).every((e) => {
      const r = e.getBoundingClientRect();
      if (r.width === 0) return true; // taken away: too little of the map is left for it
      return r.top >= m.top - 1 && r.bottom <= m.bottom + 1 && r.left >= m.left - 1 && r.right <= m.right + 1;
    });
  });
// The strip as a person sees it: at its middle, itself and not the sheet or anything else.
const onTop = (page: Page, sel: string) =>
  page.evaluate((q) => {
    const e = document.querySelector(q);
    if (!e) return false;
    const r = e.getBoundingClientRect();
    return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(q);
  }, sel);

for (const o of [{ n: "forecast slider", keys: ["plan_forecast_map"] }, { n: "live radar legend", keys: [] }]) {
  test(`@webkit phone: the strip is above the sheet, and scrolled past the map the page's buttons work · ${o.n}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
    const page = await ctx.newPage();
    let asked = 0;
    await open(page, { keys: o.keys, ai: true });
    await page.route("**/api/trips/plan/advice", (r) => { asked++; return r.fulfill(j({ headline: "Sample", cost: [], efficiency: [], weather: [], vehicle: [], model: "test" })); });
    const sel = o.keys.length ? "[data-forecast-row]" : "[data-radar-label]";
    await expect.poll(() => onTop(page, sel)).toBe(true);
    await expect.poll(() => onTop(page, "[data-radar-label]")).toBe(true);
    expect(await insideMap(page)).toBe(true);
    const s = (await page.locator(sel).boundingBox())!;
    const at = { x: s.x + 40, y: s.y + s.height / 2 };
    const button = page.getByRole("button", { name: "Get AI advice" });
    const off = async () => { const b = (await button.boundingBox())!; return Math.round(b.y + b.height / 2 - at.y); };
    await expect(async () => {
      await page.evaluate((d) => window.scrollBy(0, d), await off());
      expect(Math.abs(await off())).toBeLessThan(6);
    }).toPass();
    expect(await insideMap(page)).toBe(true);
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => asked).toBe(1);
    await ctx.close();
  });
}

// The map scrolls under the sheet: at every scroll the strip is on the sheet's edge, seen whole, and its line is not cut.
for (const view of VIEWS) for (const keys of [[], ["plan_forecast_map"]]) {
  test(`@webkit phone: scrolled to the top and back the strip stays on the sheet's edge · ${view.width}x${view.height} ${keys}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: view, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys });
    const all = ["[data-radar-label]", ...(keys.length ? ["[data-forecast-row]"] : [])];
    const seen = async (what: string) => {
      for (const sel of all) await expect.poll(() => onTop(page, sel), { message: `${what}: ${sel}` }).toBe(true);
      const gap = () => page.evaluate(() => document.querySelector("[data-plan-sheet]")!.getBoundingClientRect().top - document.querySelector("[data-trip-map] [data-radar-label]")!.getBoundingClientRect().bottom);
      await expect.poll(gap, { message: `${what}: above the sheet` }).toBeGreaterThanOrEqual(0);
      await expect.poll(gap, { message: `${what}: on its edge` }).toBeLessThan(16);
    };
    await settle(page);
    await seen("at rest");
    expect(await page.locator("[data-trip-map] [data-radar-label]").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    const rest = await page.evaluate(() => scrollY);
    expect(rest).toBeGreaterThan(40);
    await page.evaluate((y) => window.scrollTo(0, y - 40), rest);
    await seen("up a little");
    await page.evaluate(() => window.scrollTo(0, 0));
    await seen("at the top");
    // The sheet opened and closed there must not leave its height behind.
    const handle = page.locator("[data-plan-sheet-handle]");
    await handle.focus();
    const sheet = page.locator("[data-plan-sheet]");
    await page.keyboard.press("ArrowUp");
    await expect(sheet).toHaveAttribute("data-snap", "half");
    // On the small phone too little of the map is left there for a strip.
    if (view.height > 700) await seen("half open at the top");
    await page.keyboard.press("Home");
    await expect(sheet).toHaveAttribute("data-snap", "peek");
    await seen("closed at the top");
    await page.evaluate((y) => window.scrollTo(0, y), rest);
    await seen("back at rest");
    await ctx.close();
  });
}

for (const view of VIEWS) {
  for (const keys of [[], ["plan_v2"]]) test(`@webkit phone: the route keeps its size and place when Edit opens and closes · ${view.width}x${view.height} · ${keys[0] ?? "no key"}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: view, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys });
    await settle(page);
    const rest = await page.evaluate(() => scrollY);
    // Where the route's pins are in the map's own box.
    const pins = () => page.evaluate(() => {
      const m = document.querySelector("[data-trip-map]")!.getBoundingClientRect();
      return Array.from(document.querySelectorAll("[data-trip-map] .maplibregl-marker")).map((e) => { const r = e.getBoundingClientRect(); return [Math.round((r.left - m.left) / 4), Math.round((r.top - m.top) / 4)]; });
    });
    await page.locator("[data-map-loaded]").waitFor({ state: "attached" }); // its first full load frames the route once more
    const before = await pins();
    expect(before.length).toBeGreaterThan(1);
    const edit = page.locator("[data-plan-edit]");
    await page.evaluate(() => window.scrollTo(0, 0));
    await edit.click();
    await page.waitForTimeout(500);
    expect(await pins()).toEqual(before);
    for (const y of [rest, rest * 2, 0]) { await page.evaluate((y) => window.scrollTo(0, y), y); await page.waitForTimeout(300); }
    await expect(page.locator("[data-plan-bar-body]")).toBeVisible();
    await edit.click();
    await expect(page.locator("[data-plan-bar-body]")).toBeHidden();
    await page.evaluate((y) => window.scrollTo(0, y), rest);
    await page.waitForTimeout(500);
    expect(await pins()).toEqual(before);
    await ctx.close();
  });
}

for (const view of VIEWS) {
  test(`@webkit phone: with the form open every option takes a tap, without a scroll · ${view.width}x${view.height}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: view, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys: [] });
    await expect(page.locator("[data-radar-label]")).toBeVisible();
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByRole("button", { name: /Edit/ }).first().click();
    await page.getByRole("button", { name: /More options/ }).click();
    await expect(page.getByRole("button", { name: /More options/ })).toHaveAttribute("aria-expanded", "true");
    expect(await insideMap(page)).toBe(true);
    // Every control of the form now on the screen gets its own tap: nothing of the map is over it.
    const covered = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-plan-bar-body] :is(button, a, input, label)")).filter((e) => {
        const r = e.getBoundingClientRect();
        const x = r.left + r.width / 2, y = r.top + r.height / 2;
        return r.width > 0 && y > 60 && y < innerHeight && !!document.elementFromPoint(x, y)?.closest("[data-trip-map]");
      }).map((e) => e.textContent || e.getAttribute("aria-label")));
    expect(covered).toEqual([]);
    // The form pushed the map down without a scroll: the strip followed, as long as there is room for it above the sheet.
    const behind = () => page.evaluate(() => {
      const r = document.querySelector("[data-trip-map] [data-radar-label]")?.getBoundingClientRect();
      const top = document.querySelector("[data-trip-map]")!.getBoundingClientRect().top, sheet = document.querySelector("[data-plan-sheet]")!.getBoundingClientRect().top;
      return !!r && r.width > 0 && sheet - top > 76 && r.bottom > document.querySelector("[data-plan-sheet]")!.getBoundingClientRect().top;
    });
    await expect.poll(behind).toBe(false);
    const tolls = page.getByText("Tolls", { exact: true });
    const b = (await tolls.boundingBox())!;
    const pressed = () => tolls.evaluate((e) => { const c = e.closest("label")?.querySelector("input"); return c ? String(c.checked) : e.closest("button")?.getAttribute("aria-pressed"); });
    const sheetTop = (await page.locator("[data-plan-sheet]").boundingBox())!.y;
    // On the small phone it is under the sheet until a person scrolls; on the other its upper half shows.
    if (view.height > 700) {
      expect(b.y + 6).toBeLessThan(sheetTop);
      const before = await pressed();
      expect(["true", "false"]).toContain(before);
      await page.mouse.click(b.x + b.width / 2, b.y + 6);
      await expect.poll(pressed).not.toBe(before);
    }
    await ctx.close();
  });
}

test("@webkit phone: turned to landscape the side menu works, and turned back the strip is above the sheet", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
  const page = await ctx.newPage();
  await open(page, { keys: [] });
  await expect.poll(() => onTop(page, "[data-radar-label]")).toBe(true);
  // A map the person has moved is not framed again.
  await page.mouse.move(200, 400);
  await page.mouse.down();
  await page.mouse.move(230, 420, { steps: 5 });
  await page.mouse.up();
  await page.setViewportSize({ width: 852, height: 393 });
  await expect.poll(() => insideMap(page)).toBe(true);
  await page.evaluate(() => window.scrollBy(0, 10));
  await page.setViewportSize({ width: 393, height: 852 });
  await expect.poll(() => onTop(page, "[data-radar-label]")).toBe(true);
  expect(await insideMap(page)).toBe(true);
  await page.setViewportSize({ width: 852, height: 393 });
  await expect.poll(() => insideMap(page)).toBe(true);
  const truck = (await page.getByRole("link", { name: "Truck" }).first().boundingBox())!;
  await page.mouse.click(truck.x + truck.width / 2, truck.y + truck.height / 2);
  await expect(page).not.toHaveURL(/trips\/plan/);
  await ctx.close();
});
