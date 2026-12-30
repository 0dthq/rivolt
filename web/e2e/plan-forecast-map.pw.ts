import fs from "node:fs";
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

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

type Opts = { keys?: string[]; hours?: { status: number; body?: unknown }; view?: { width: number; height: number }; scheme?: "light" | "dark"; untimed?: boolean; flaky?: boolean; ai?: boolean; radarOff?: boolean; chargersWait?: boolean; slowSettings?: boolean };
async function open(page: Page, o: Opts = {}) {
  const keys = o.keys ?? ["plan_forecast_map"];
  const tiles: string[] = [];
  let frames = 0;
  let hoursCalls = 0;
  await stubApi(page, { designPreview: keys });
  if (o.chargersWait) await page.route("**/api/maps/corridor-layers", () => {}); // never answered: a line more in the Chargers panel frames the route again, on purpose
  // No owned truck, and always answered. Unanswered, the app asks again for some 10 s, and the planner's bar holds a second line until it gives
  // up: then everything under the bar moves up by that line, in the middle of whatever a test is measuring.
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: [] })));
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
  if (o.radarOff) await page.route("**/api/settings/planner", (r) => r.fulfill(j({ drive_mode: "EVERYDAY", corridor: "normal", start_exclude_mi: 0, min_fast_kw: 0, layers_on: ["dcfc"], preferred_only: false, weather_on: true, radar_on: false })));
  // The account's planner settings, answered late: what matters is when they were asked for.
  if (o.slowSettings) await page.route("**/api/settings/planner", async (r) => { await new Promise((done) => setTimeout(done, 1500)); await r.fallback(); });
  const settings = o.slowSettings ? page.waitForResponse("**/api/settings/planner") : null;
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await settings; // a person reads the form first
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
  await expect.poll(() => seen.tiles.length).toBeGreaterThan(0);
  await setStep(page, 4);
  await expect(page.locator("[data-forecast-line]")).toHaveText("The forecast doesn't reach this hour.");
  // No picture for this hour: just the hour, no legend, credit or "Forecast for" under the line.
  await expect(page.locator("[data-radar-label]")).toHaveText(/^\d{1,2}\s?[ap]m$/i);
  await expect(page.locator("[data-radar-label] [data-strip-bar]")).toHaveCount(0);
  // The scrubber has settled and the old hour's last tiles are in: the count stands still.
  let before = -1;
  await expect.poll(() => { const n = seen.tiles.length, same = n === before; before = n; return same; }, { intervals: [1500] }).toBe(true);
  await quiet(page, { stillFor: 800 });
  expect(seen.tiles.length).toBe(before);
  expect(seen.tiles.every((t) => t.includes("/2026120112/0/"))).toBe(true); // nothing was ever asked for hour 3 or 4
  await setStep(page, 1);
  await expect(page.locator("[data-forecast-line]")).toHaveCount(0);
});

test("a theme flip replaces the map style: the forecast layer comes back", async ({ page }) => {
  const seen = await open(page);
  await expect(radarButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => seen.tiles.length).toBeGreaterThan(0);
  await quiet(page, { stillFor: 800 });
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
  await quiet(page, { stillFor: 800 });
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
      await quiet(page, { stillFor: 1200 });
      fs.mkdirSync(SHOTS!, { recursive: true });
      await shot(page, `${SHOTS}/forecast-${name}-${scheme}.png`);
      await setStep(page, 4);
      await expect(page.locator("[data-forecast-line]")).toBeVisible();
      await shot(page, `${SHOTS}/forecast-${name}-${scheme}-past-horizon.png`);
      await ctx.close();
    });
  }
}

// On a phone the strip was fixed on the screen and took the taps of what lay under it. It has a row of its own above the map now: the page's own
// buttons take a real tap at their place on the screen, with the strip showing.
// After a plan the page scrolls to its map, and keeps at it until a person touches, scrolls or types: wait for it to rest, then take over with a key.
const settle = async (page: Page) => {
  await expect(page.locator("[data-trip-map] [data-radar-label]")).toBeVisible();
  let last = -1;
  await expect.poll(async () => { const y = await page.evaluate(() => scrollY), same = y > 40 && y === last; last = y; return same; }, { intervals: [300] }).toBe(true);
  await page.keyboard.press("Shift");
};
const tapPhone = async (browser: Browser, view: { width: number; height: number }, keys: string[], run: (page: Page) => Promise<void>) => {
  const ctx = await browser.newContext({ viewport: view, colorScheme: "light" });
  const page = await ctx.newPage();
  await open(page, { keys, ai: true });
  await settle(page);
  await run(page);
  await ctx.close();
};
const middle = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };

for (const keys of [[], ["plan_forecast_map"]]) {
  test(`@webkit phone: with the strip showing, Tolls and Get AI advice take a tap · ${keys[0] ?? "live radar"}`, async ({ browser }) => {
    await tapPhone(browser, { width: 393, height: 852 }, keys, async (page) => {
      let asked = 0;
      await page.route("**/api/trips/plan/advice", (r) => { asked++; return r.fulfill(j({ headline: "Sample", cost: [], efficiency: [], weather: [], vehicle: [], model: "test" })); });
      // The button scrolled to where the strip was: just above the sheet.
      const advice = page.getByRole("button", { name: "Get AI advice" });
      const edge = (await page.locator("[data-plan-sheet]").boundingBox())!.y - (keys.length ? 45 : 16);
      await expect(async () => {
        await page.evaluate((d) => window.scrollBy(0, d), Math.round((await middle(advice)).y - edge));
        expect(Math.abs((await middle(advice)).y - edge)).toBeLessThan(6);
      }).toPass();
      const a = await middle(advice);
      await page.mouse.click(a.x, a.y);
      await expect.poll(() => asked).toBe(1);

      await page.evaluate(() => window.scrollTo(0, 0));
      await page.locator("[data-plan-edit]").click();
      await page.getByRole("button", { name: /More options/ }).click();
      const tolls = page.locator("label", { hasText: "Tolls" }).first();
      const on = await tolls.locator("input").isChecked();
      const b = (await tolls.boundingBox())!;
      expect(b.y + 6).toBeLessThan((await page.locator("[data-plan-sheet]").boundingBox())!.y); // on the screen without a scroll
      await page.mouse.click(b.x + b.width / 2, b.y + 6);
      await expect(tolls.locator("input")).toBeChecked({ checked: !on });
    });
  });
}

test("@webkit phone: in landscape, with the strip showing, the side menu takes a tap", async ({ browser }) => {
  await tapPhone(browser, { width: 852, height: 393 }, [], async (page) => {
    const t = await middle(page.getByRole("link", { name: "Truck" }).first());
    await page.mouse.click(t.x, t.y);
    await expect(page).toHaveURL(/\/truck/);
  });
});

// The route is drawn as large, and as far from the map's top left, as it was before the strip had a row of its own (width x height at left, top of the pins).
// Without a truck, so the summary line keeps no room for a battery figure. With no numbers, only the radar's switch is checked: there the Chargers panel's lines, and so the route's room, depend on the system's font.
for (const c of [
  { view: { width: 375, height: 667 }, keys: [], route: [293, 244, 24, 117] },
  { view: { width: 393, height: 852 }, keys: [], route: [311, 261, 24, 201] },
  { view: { width: 375, height: 667 }, keys: ["plan_v2"], route: null },
  { view: { width: 393, height: 852 }, keys: ["plan_v2"], route: [331, 277, 14, 179] },
]) {
  test(`@webkit phone: the strip's row takes nothing from the route · ${c.view.width}x${c.view.height} ${c.keys}`, async ({ browser }) => {
    await tapPhone(browser, c.view, c.keys, async (page) => {
      const place = () => page.evaluate(() => {
        const m = document.querySelector("[data-map-canvas]")!.getBoundingClientRect();
        const p = Array.from(document.querySelectorAll("[data-trip-map] .maplibregl-marker")).map((e) => e.getBoundingClientRect());
        const xs = p.map((r) => r.left + r.width / 2 - m.left), ys = p.map((r) => r.top + r.height / 2 - m.top);
        return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), Math.min(...xs), Math.min(...ys)];
      });
      const off = async (want: number[]) => Math.max(...(await place()).map((g, i) => Math.abs(g - want[i])));
      await expect(page.locator("[data-map-chips]")).toContainText("No chargers in this area"); // the panel's last line: the route is framed again under it
      await quiet(page, { stillFor: 400 });
      if (c.route) await expect.poll(() => off(c.route)).toBeLessThan(3);
      const before = await place();
      // The radar switched off takes the row away and moves the map up by it; the route stays as it is in the map, and again when it comes back.
      const row = () => page.evaluate(() => document.querySelector("[data-map-canvas]")!.getBoundingClientRect().top - document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top);
      const chip = page.locator("[data-radar-chip]");
      for (const on of [false, true]) {
        await chip.click();
        await expect(chip).toHaveAttribute("aria-pressed", String(on));
        await expect.poll(row).toBeCloseTo(on ? 29 : 1, 0); // with the area's border
        await quiet(page, { stillFor: 400 });
        expect(await off(before)).toBeLessThan(1);
      }
    });
  });
}

// The row comes and goes with the window's width, with no new render to help: a tablet turned with the radar on keeps its strip, in both layouts.
for (const keys of [[], ["plan_forecast_map"]]) {
  test(`@webkit phone: a tablet turned with the radar on keeps the strip in view · ${keys[0] ?? "live radar"}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 }, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys, ai: true });
    await expect(page.locator("[data-map-strip]")).toContainText("NOAA");
    const at = () => page.evaluate(() => {
      const s = document.querySelector("[data-map-strip]")!.firstElementChild!.getBoundingClientRect();
      const m = document.querySelector("[data-map-canvas]")!.getBoundingClientRect();
      const a = document.querySelector("[data-plan-area='map']")!.getBoundingClientRect();
      if (s.height < 10 || s.top < a.top || s.bottom > a.bottom) return "cut off";
      return s.bottom <= m.top + 1 ? "above the map" : "on the map";
    });
    await expect.poll(at).toBe("on the map");
    for (const [size, where] of [[{ width: 768, height: 1024 }, "above the map"], [{ width: 1024, height: 768 }, "on the map"], [{ width: 768, height: 1024 }, "above the map"]] as const) {
      await page.setViewportSize(size);
      await expect.poll(at).toBe(where);
    }
    await ctx.close();
  });
}

// The route's size in px, how much the map's controls take, and whether they are there at all.
const framed = (page: Page) => page.evaluate(() => {
  const p = Array.from(document.querySelectorAll("[data-trip-map] .maplibregl-marker")).map((e) => e.getBoundingClientRect());
  const xs = p.map((r) => r.left), ys = p.map((r) => r.top);
  const chips = document.querySelector<HTMLElement>("[data-map-chips]")!.offsetHeight;
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), chips].map(Math.round).join(" ");
});

// The route as framed once the page has all it asked for: the Chargers panel's last line frames it again, on a slow page well after the map is up.
const framedAtRest = async (page: Page) => {
  await expect(page.locator("[data-map-chips]")).toContainText("No chargers in this area");
  let last = "";
  await expect.poll(async () => { const now = await framed(page), same = now === last; last = now; return same; }, { intervals: [600] }).toBe(true);
  return last;
};

// The trip card takes its room before the route is framed for the first time: from the first frame it is seen in, the route keeps its size.
for (const [keys, slowSettings] of [[["plan_v2"], false], [["plan_v2"], true]] as const) {
  test(`@webkit phone: the route does not jump after the plan opened · ${keys[0]}${slowSettings ? " · settings answer late" : ""}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 659 }, colorScheme: "light" });
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      const w = window as unknown as { sizes: string[] };
      w.sizes = [];
      const look = () => {
        const p = Array.from(document.querySelectorAll("[data-trip-map] .maplibregl-marker")).map((e) => e.getBoundingClientRect());
        const xs = p.map((r) => r.left), ys = p.map((r) => r.top);
        const size = p.length < 2 ? "" : [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map(Math.round).join(" ");
        if (size && size !== w.sizes[w.sizes.length - 1]) w.sizes.push(size);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    await open(page, { keys: [...keys], ai: true, chargersWait: true, slowSettings });
    await expect(page.locator("[data-map-drawn]:not([data-map-drawn='0'])")).toHaveCount(1);
    await quiet(page, { held: /corridor-layers/, stillFor: 1500 });
    const sizes = await page.evaluate(() => (window as unknown as { sizes: string[] }).sizes);
    // The first framing is the last one: nothing that comes late (the chips, the radar row, the sheet's slide, the settings) moves the route.
    for (const side of [0, 1]) {
      const px = sizes.map((z) => Number(z.split(" ")[side]));
      expect(Math.max(...px) - Math.min(...px), sizes.join(", ")).toBeLessThanOrEqual(1); // rounding
    }
    await ctx.close();
  });
}

for (const keys of [[], ["plan_v2"]]) {
  test(`@webkit phone: turned to landscape and back, the map has its controls and the route its size again · ${keys[0] ?? "no key"}`, async ({ browser }) => {
    await tapPhone(browser, { width: 393, height: 659 }, keys, async (page) => {
      const before = await framedAtRest(page);
      await page.setViewportSize({ width: 734, height: 343 });
      await expect(page.locator("[data-map-tight]")).toHaveCount(1); // too little map for the controls
      await page.setViewportSize({ width: 393, height: 659 });
      await expect.poll(() => framed(page)).toBe(before);
    });
  });
}

test("@webkit phone: Edit opened and closed leaves the route its size on the map", async ({ browser }) => {
  await tapPhone(browser, { width: 375, height: 667 }, ["plan_v2"], async (page) => {
    const before = await framedAtRest(page);
    const edit = page.locator("[data-plan-edit]");
    await page.evaluate(() => window.scrollTo(0, 0));
    await edit.click();
    await quiet(page, { stillFor: 600 }); // the sheet lowers, and the map would follow it
    await page.evaluate(() => window.scrollTo(0, 0));
    await edit.click();
    await quiet(page, { stillFor: 600 });
    await expect.poll(() => framed(page)).toBe(before);
  });
});

test("@webkit phone: a sheet still moving when the map would follow it leaves the route framed for where the sheet ends", async ({ browser }) => {
  await tapPhone(browser, { width: 393, height: 852 }, [], async (page) => {
    const handle = page.locator("[data-plan-sheet] button").first();
    const half = async () => {
      await handle.press("ArrowUp");
      await expect(page.locator('[data-plan-sheet][data-snap="half"]')).toHaveCount(1);
      await quiet(page, { stillFor: 1000 });
      return framed(page);
    };
    const low = await framedAtRest(page);
    const want = await half();
    expect(want).not.toBe(low);
    await handle.press("ArrowDown");
    await expect.poll(() => framed(page)).toBe(low);
    await page.addStyleTag({ content: "[data-plan-sheet] { transition-duration: 1s !important; }" }); // a slow phone
    expect(await half()).toBe(want);
  });
});

// The page scrolled to its top (as Edit has it) leaves little of the map above the sheet: the route is framed for where the page rests, not for that.
for (const keys of [[], ["plan_v2"]]) for (const edit of [false, true]) {
  test(`@webkit phone: turned and back with the page at its top${edit ? ", Edit open" : ""}, the route keeps its size and the map its controls · ${keys[0] ?? "no key"}`, async ({ browser }) => {
    const view = { width: 393, height: 659 };
    await tapPhone(browser, view, keys, async (page) => {
      const before = await framedAtRest(page);
      const top = () => page.evaluate(() => window.scrollTo(0, 0));
      await top();
      if (edit) await page.locator("[data-plan-edit]").click();
      await quiet(page, { stillFor: 600 });
      await page.setViewportSize({ width: 734, height: 343 });
      await quiet(page, { stillFor: 600 });
      await page.setViewportSize(view);
      await quiet(page, { stillFor: 600 });
      await top();
      if (edit) await page.locator("[data-plan-edit]").click();
      await quiet(page, { stillFor: 600 });
      await expect.poll(() => framed(page)).toBe(before);
      await expect(page.locator("[data-map-tight]")).toHaveCount(0);
    });
  });
}

test("@webkit phone: Edit tapped right after the sheet was lowered, then closed, leaves the route framed for the low sheet", async ({ browser }) => {
  await tapPhone(browser, { width: 393, height: 659 }, ["plan_v2"], async (page) => {
    const before = await framedAtRest(page);
    await page.locator("[data-plan-sheet] button").first().press("ArrowUp");
    await expect.poll(() => framed(page)).not.toBe(before);
    await page.evaluate(async () => {
      document.querySelector<HTMLElement>("[data-plan-sheet-map]")!.click();
      await new Promise((r) => setTimeout(r, 100)); // the map has not followed the sheet yet
      document.querySelector<HTMLElement>("[data-plan-edit]")!.click();
    });
    await quiet(page, { stillFor: 600 });
    await page.locator("[data-plan-edit]").click();
    await quiet(page, { stillFor: 600 });
    await expect.poll(() => framed(page)).toBe(before);
  });
});

for (const keys of [[], ["plan_forecast_map"], ["plan_v2"]]) {
  test(`@webkit phone: the radar switched on after the plan opened leaves the credits and the trip card above the sheet · ${keys[0] ?? "no key"}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys, radarOff: true });
    await expect(radarButton(page)).toHaveAttribute("aria-pressed", "false");
    await quiet(page, { stillFor: 1000 }); // the page has scrolled to the map and stopped aiming for it
    // How far the sheet's top is below the credits button and the trip card, and the route's size.
    const look = () => page.evaluate(() => {
      const sheet = document.querySelector("[data-plan-sheet]")!.getBoundingClientRect().top;
      const under = [".maplibregl-ctrl-attrib-button", ".rivolt-trip-card"].map((q) => Math.round(sheet - document.querySelector(`[data-trip-map] ${q}`)!.getBoundingClientRect().bottom));
      const xs = Array.from(document.querySelectorAll("[data-trip-map] .maplibregl-marker")).map((e) => e.getBoundingClientRect().left);
      return [...under, Math.round(Math.max(...xs) - Math.min(...xs))];
    });
    const off = await look();
    expect(off[0]).toBeGreaterThanOrEqual(0);
    expect(off[1]).toBeGreaterThanOrEqual(0);
    for (const pressed of ["true", "false"]) {
      await radarButton(page).click();
      await expect(radarButton(page)).toHaveAttribute("aria-pressed", pressed);
      await expect.poll(look).toEqual(off);
    }
    await ctx.close();
  });
}

// How far the sheet's top is below the credits button, the trip card and the lowest pin.
const aboveSheet = (page: Page) => page.evaluate(() => {
  const sheet = document.querySelector("[data-plan-sheet]")!.getBoundingClientRect().top;
  const low = (q: string) => Math.max(...Array.from(document.querySelectorAll(`[data-trip-map] ${q}`)).map((e) => e.getBoundingClientRect().bottom));
  return Math.round(sheet - Math.max(...[".maplibregl-ctrl-attrib-button", ".rivolt-trip-card", ".maplibregl-marker"].map(low)));
});

test("@webkit phone: the sheet raised while Edit is open, then Done, leaves the route, the card and the credits above the sheet", async ({ browser }) => {
  await tapPhone(browser, { width: 393, height: 659 }, ["plan_v2"], async (page) => {
    const before = await framedAtRest(page), rest = await page.evaluate(() => scrollY);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("[data-plan-edit]").click();
    await expect(page.locator('[data-plan-sheet][data-snap="min"]')).toHaveCount(1);
    await page.locator("[data-plan-sheet] button").first().press("ArrowUp");
    await expect(page.locator('[data-plan-sheet][data-snap="peek"]')).toHaveCount(1);
    await quiet(page, { stillFor: 600 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("[data-plan-edit]").click();
    await quiet(page, { stillFor: 600 });
    await page.evaluate((y) => window.scrollTo(0, y), rest);
    await expect.poll(() => framed(page)).toBe(before);
    expect(await aboveSheet(page)).toBeGreaterThanOrEqual(0);
  });
});

for (const keys of [[], ["plan_v2"]]) {
  test(`@webkit phone: a plan made in landscape, turned to portrait, has its card and credits above the sheet · ${keys[0] ?? "no key"}`, async ({ browser }) => {
    await tapPhone(browser, { width: 734, height: 343 }, keys, async (page) => {
      await page.setViewportSize({ width: 393, height: 659 });
      // Waited for, not looked at once: a slow machine refits the map well after the turn (run 52683906316 measured -34 mid-redraw).
      await quiet(page, { stillFor: 1000 });
      await expect.poll(() => aboveSheet(page)).toBeGreaterThanOrEqual(0);
    });
  });
}

// From here on, how often the page scrolled itself. Its position does not tell: Chromium shifts by itself to keep the content in place when a line wraps.
const countMoves = async (page: Page) => {
  await page.evaluate(() => {
    const w = window as unknown as { moved: number }, real = window.scrollTo.bind(window);
    w.moved = 0;
    window.scrollTo = ((o: ScrollToOptions) => { w.moved++; real(o); }) as typeof window.scrollTo;
  });
  return () => page.evaluate(() => (window as unknown as { moved: number }).moved);
};

test("@webkit phone: a turned phone rests on the map again, also when turned back at once, and a page scrolled elsewhere stays there", async ({ browser }) => {
  const up = { width: 393, height: 852 }, flat = { width: 852, height: 393 };
  await tapPhone(browser, up, ["plan_v2"], async (page) => {
    const y = () => page.evaluate(() => Math.round(scrollY));
    const rest = await y();
    await page.setViewportSize(flat);
    // eslint-disable-next-line no-restricted-syntax -- the pace of the gesture is what is tested
    await page.waitForTimeout(50); // the pace of the turn itself: back before the page has rested
    await page.setViewportSize(up);
    await quiet(page, { stillFor: 800 });
    expect(await y()).toBe(rest);
    await page.evaluate(() => window.scrollTo(0, 300));
    await quiet(page, { stillFor: 300 });
    const moved = await countMoves(page);
    await page.setViewportSize({ width: 375, height: 852 });
    await quiet(page, { stillFor: 800 });
    expect(await moved()).toBe(0);
  });
});

test("@webkit phone: a phone turned while Edit is open stays at the form, and rests on the map again once Edit is closed there", async ({ browser }) => {
  const up = { width: 393, height: 659 }, flat = { width: 734, height: 343 };
  await tapPhone(browser, up, ["plan_v2"], async (page) => {
    const y = () => page.evaluate(() => Math.round(scrollY));
    const rest = await y();
    const edit = page.locator("[data-plan-edit]");
    const turn = async (view: { width: number; height: number }) => { await page.setViewportSize(view); await quiet(page, { stillFor: 700 }); };
    await edit.click(); // from the resting place: the form opens without a scroll
    await quiet(page, { stillFor: 600 });
    const open = await y();
    await turn(flat);
    expect(await y()).toBeLessThanOrEqual(open + 60);
    await turn(up);
    expect(await y()).toBeLessThanOrEqual(open + 60);
    // Scrolled down to the map with the form open: the page is not moved there either.
    await page.locator("[data-plan-area='map']").evaluate((e) => window.scrollTo(0, Math.round(e.getBoundingClientRect().top + scrollY - document.querySelector("header.sticky")!.getBoundingClientRect().height - 8)));
    await quiet(page, { stillFor: 300 });
    const moved = await countMoves(page);
    await turn({ width: 375, height: 659 });
    await turn(up);
    expect(await moved()).toBe(0);
    await page.evaluate((top) => document.documentElement.scrollTo(0, top), rest);
    await quiet(page, { stillFor: 100 });
    await edit.click(); // closed at the resting place, again without a scroll
    await quiet(page, { stillFor: 600 });
    await turn(flat);
    await turn(up);
    expect(await y()).toBe(rest);
    expect(await moved()).toBeGreaterThan(0);
  });
});
