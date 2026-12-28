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

// The strip rides the sheet's edge, fixed on the screen. Scrolled past the map it lay over the page: at 393 px over "Get AI advice", which could not be
// pressed there. Real mouse clicks at the screen, no scrollIntoView: the button is brought to where the strip was.
for (const o of [{ n: "forecast slider", keys: ["plan_forecast_map"] }, { n: "live radar legend", keys: [] }]) {
  test(`@webkit phone: scrolled past the map, the strip is not over the page's buttons · ${o.n}`, async ({ browser }, info) => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
    const page = await ctx.newPage();
    let asked = 0;
    await open(page, { keys: o.keys, ai: true });
    await page.route("**/api/trips/plan/advice", (r) => { asked++; return r.fulfill(j({ headline: "Sample", cost: [], efficiency: [], weather: [], vehicle: [], model: "test" })); });
    const strip = page.locator(o.keys.length ? "[data-forecast-row]" : "[data-radar-label]");
    await expect(strip).toBeVisible();
    const s = (await strip.boundingBox())!;
    const at = { x: s.x + 40, y: s.y + s.height / 2 };
    const button = page.getByRole("button", { name: "Get AI advice" });
    const toStrip = async () => {
      const b = (await button.boundingBox())!;
      return Math.round(b.y + b.height / 2 - at.y);
    };
    await page.mouse.move(200, 300);
    await expect(async () => {
      await page.evaluate((d) => window.scrollBy(0, d), await toStrip());
      expect(Math.abs(await toStrip())).toBeLessThan(6);
    }).toPass();
    await page.screenshot({ path: info.outputPath("scrolled.png") });
    await expect(strip).toBeHidden();
    await page.mouse.click(at.x, at.y);
    await expect.poll(() => asked).toBe(1);
    // Back at the map, the strip is back.
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(strip).toBeVisible();
    await ctx.close();
  });
}

// With Edit open the form lies above the map, and the strip lay on the form: a tap on More options did nothing on a small phone.
for (const view of [{ width: 375, height: 667 }, { width: 393, height: 852 }]) {
  test(`@webkit phone: with Edit open the strip is not over the form · ${view.width}x${view.height}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: view, colorScheme: "light" });
    const page = await ctx.newPage();
    await open(page, { keys: [] });
    const strip = page.locator("[data-radar-label]");
    await expect(strip).toBeVisible();
    const s = (await strip.boundingBox())!;
    await page.getByRole("button", { name: /Edit/ }).first().click();
    const more = page.getByRole("button", { name: /More options/ });
    await expect(more).toBeVisible();
    const at = { x: s.x + 40, y: s.y + s.height / 2 };
    if (view.width === 375) {
      // More options brought to where the strip was, then a tap there.
      const off = async () => { const b = (await more.boundingBox())!; return Math.round(b.y + b.height / 2 - at.y); };
      await expect(async () => {
        await page.evaluate((d) => window.scrollBy(0, d), await off());
        expect(Math.abs(await off())).toBeLessThan(6);
      }).toPass();
      await page.mouse.click(at.x, at.y);
    } else await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    // The form's last options brought to where the strip was: a tap there meets the form.
    await expect.poll(() => page.evaluate((p) => {
      const form = document.querySelector("[data-plan-bar-body]")!;
      window.scrollBy(0, form.getBoundingClientRect().bottom - p.y - 60);
      return !!document.elementFromPoint(p.x, p.y)?.closest("[data-plan-bar-body]");
    }, at)).toBe(true);
    await expect(strip).toBeHidden();
    await ctx.close();
  });
}

// Turned to landscape, scrolled a little and turned back, with a map the person has moved (it is not framed again): the strip is back with the map.
test("@webkit phone: turned and turned back, the strip follows the map without a scroll", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
  const page = await ctx.newPage();
  await open(page, { keys: [] });
  const strip = page.locator("[data-radar-label]");
  await expect(strip).toBeVisible();
  await page.mouse.move(200, 400);
  await page.mouse.down();
  await page.mouse.move(230, 420, { steps: 5 });
  await page.mouse.up();
  const overMap = () => page.evaluate(() => {
    const l = document.querySelector("[data-trip-map] [data-radar-label]")!;
    const r = l.getBoundingClientRect(), m = l.closest("[data-trip-map]")!.getBoundingClientRect();
    return { shown: getComputedStyle(l).visibility === "visible", on: r.bottom <= m.bottom + 10 && r.top >= m.top - 10 };
  });
  await page.setViewportSize({ width: 852, height: 393 });
  await expect.poll(async () => { const s = await overMap(); return s.shown === s.on; }).toBe(true);
  await page.evaluate(() => window.scrollBy(0, 10));
  await expect(strip).toBeHidden();
  await page.setViewportSize({ width: 393, height: 852 });
  await expect.poll(overMap).toEqual({ shown: true, on: true });
  await ctx.close();
});
