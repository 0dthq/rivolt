import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

// The planner map set up again and again the way a person does it: plan, plan again, the theme flipped, another saved trip. Nothing may crash, the
// radar layers are added over what is there, and the trip card stays one. All figures are made up.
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

type Opts = { keys?: string[]; hours?: { status: number; body?: unknown }; view?: { width: number; height: number }; scheme?: "light" | "dark"; untimed?: boolean; flaky?: boolean; ai?: boolean; radarOff?: boolean };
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
  await page.route("**/api/trips/saved", (r) => r.fulfill(j(["Old trip", "Next trip"].map((name, i) => ({ id: `st-${i}`, name, inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" })))));
  await page.route("**/api/trips/plan", (r) => r.fulfill(j(o.untimed ? DEMO_PLAN : TIMED)));
  if (o.radarOff) await page.route("**/api/settings/planner", (r) => r.fulfill(j({ drive_mode: "EVERYDAY", corridor: "normal", start_exclude_mi: 0, min_fast_kw: 0, layers_on: ["dcfc"], preferred_only: false, weather_on: true, radar_on: false })));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect(page.getByText(/Sample Fast Charge, Barstow/).first()).toBeVisible();
  return { tiles, frames: () => frames, hoursCalls: () => hoursCalls };
}

for (const forecast of [true, false]) {
  test(`plan, plan again, theme, another trip · ${forecast ? "forecast" : "live"} radar`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.emulateMedia({ colorScheme: "dark" });
    await open(page, { keys: forecast ? ["plan_forecast_map"] : [] });
    await expect(page.locator(forecast ? "[data-forecast-slider]" : "[data-radar-label]").first()).toBeVisible();
    const card = page.locator("[data-trip-map] .rivolt-trip-card");
    const colour = () => card.first().evaluate((el) => (el as HTMLElement).style.color);
    await expect(card).toHaveCount(1);
    const submit = page.locator("[data-plan-submit] button[type=submit]");
    const again = async () => {
      if (!(await submit.isVisible())) await page.locator("[data-plan-edit]").click();
      await submit.click();
      await expect(card).toHaveCount(1);
    };
    await again();
    const dark = await colour();
    for (const scheme of ["light", "dark", "light"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect(page.locator("[data-trip-map] [data-flavor]")).toHaveAttribute("data-flavor", scheme);
      await quiet(page, { stillFor: 600 }); // the new style loads and the route is drawn on it
      await expect(card).toHaveCount(1);
      if (scheme === "light") expect(await colour()).not.toBe(dark);
      else expect(await colour()).toBe(dark);
    }
    await again();
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /Next trip/ }).click();
    await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
    await again();
    await expect(page.getByText("Trip view crashed")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}
