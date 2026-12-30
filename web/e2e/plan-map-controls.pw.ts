import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";
import { quiet } from "./settle";

// When the planner's map frames a route, the start and the destination, with their labels, stay clear of what lies over the map: the zoom
// and radar buttons at the left, the charger filter at the top, the distance card and the credits at the bottom, the phone's sheet.
const SHOTS = process.env.MAP_SHOTS;
test.beforeAll(() => void (SHOTS && fs.mkdirSync(SHOTS, { recursive: true })));

// A precision-6 polyline of (lat, lon) points.
function encode6(pts: [number, number][]): string {
  let out = "";
  let pLa = 0;
  let pLo = 0;
  const put = (v: number) => {
    let u = v < 0 ? ~(v << 1) : v << 1;
    while (u >= 0x20) {
      out += String.fromCharCode((0x20 | (u & 0x1f)) + 63);
      u >>= 5;
    }
    out += String.fromCharCode(u + 63);
  };
  for (const [la, lo] of pts) {
    const a = Math.round(la * 1e6);
    const b = Math.round(lo * 1e6);
    put(a - pLa);
    put(b - pLo);
    pLa = a;
    pLo = b;
  }
  return out;
}

type Pt = { label: string; lat: number; lon: number };
const CHICAGO: Pt = { label: "Chicago", lat: 41.88, lon: -87.63 };
const MADISON: Pt = { label: "Madison", lat: 43.07, lon: -89.4 };
const UPNORTH: Pt = { label: "Marquette", lat: 46.54, lon: -87.63 };

const TRIPS = [
  ["northwest", CHICAGO, MADISON],
  ["southeast", MADISON, CHICAGO],
  ["north", CHICAGO, UPNORTH],
] as const;

const json = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });

async function open(page: Page, from: Pt, to: Pt) {
  const keys = ["plan_v2", "plan_forecast_map"];
  const line: [number, number][] = Array.from({ length: 41 }, (_, i) => [from.lat + ((to.lat - from.lat) * i) / 40, from.lon + ((to.lon - from.lon) * i) / 40]);
  const route0 = DEMO_PLAN.Routes[0];
  const plan = {
    ...DEMO_PLAN,
    Routes: [{
      ...route0,
      route_polyline: encode6(line),
      Waypoints: [
        { ...route0.Waypoints[0], Name: from.label, Latitude: from.lat, Longitude: from.lon },
        { ...route0.Waypoints[2], Name: to.label, Latitude: to.lat, Longitude: to.lon },
      ],
    }],
  };
  await stubApi(page, { designPreview: keys });
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(json({ vehicles: [] })));
  await page.route("**/api/config", (r) =>
    r.fulfill(json({
      features: { trip_planner_enabled: true, landing_enabled: false, demo_enabled: false, signup_enabled: true, design_preview: keys },
      tiles: { url: "/api/maps/tiles/us.pmtiles", chargers_url: "/api/maps/tiles/chargers.pmtiles", glyphs_url: "/api/maps/glyphs/{fontstack}/{range}.pbf", radar_url: "/api/maps/radar/{t}/{z}/{x}/{y}.png", radar_frame_url: "/api/maps/radar/frame", radar_minzoom: 3, radar_maxzoom: 9 },
      impersonation: { disabled: true },
    })),
  );
  // No charger layer is on, so the filter is its one row (as it is with chargers in view): the route is framed closest to the buttons.
  await page.route("**/api/settings/planner", (r) => r.fulfill(json({ drive_mode: "EVERYDAY", corridor: "normal", start_exclude_mi: 0, min_fast_kw: 0, layers_on: [], preferred_only: false, weather_on: true, radar_on: true })));
  await page.route("**/api/maps/radar/frame", (r) => r.fulfill(json({ frame_unix: Math.floor(Date.now() / 1000) - 300 })));
  const inputs = { origin: from, destination: to, extra_stops: [], overnight_flags: [] };
  await page.route("**/api/trips/saved", (r) => r.fulfill(json([{ id: "st-map", name: "Map trip", inputs, plan, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Map trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-plan-area='map'] [data-map-drawn]:not([data-map-drawn='0'])").first()).toBeAttached();
}

// What lies over an end pin or its label, by name; empty when both ends are clear.
const covered = (page: Page) =>
  page.locator("[data-plan-area='map'] [data-map-drawn]").first().evaluate((el) => {
    const here = el.getBoundingClientRect();
    const controls = [
      ["zoom", ".maplibregl-ctrl-top-left .maplibregl-ctrl-group"], ["radar", "[data-radar-chip]"], ["weather", "[data-weather-chip]"], ["filter", "[data-map-chips]"],
      ["radar strip", "[data-radar-label]"], ["distance", ".rivolt-trip-card"], ["credits", ".maplibregl-ctrl-attrib-button"], ["sheet", "[data-plan-sheet]"],
    ].flatMap(([name, sel]) => Array.from(document.querySelectorAll(sel)).filter((c) => c.getClientRects().length > 0).map((c) => ({ name, r: c.getBoundingClientRect() })));
    const pins = Array.from(el.querySelectorAll(".maplibregl-marker > *")).map((m, i) => ({ name: `pin ${i}`, r: m.getBoundingClientRect() }));
    const labels = (JSON.parse(el.getAttribute("data-pill-boxes") || "[]") as number[][]).map((b, i) => ({ name: `label ${i}`, r: new DOMRect(here.left + b[0], here.top + b[1], b[2] - b[0], b[3] - b[1]) }));
    const out: string[] = [];
    if (pins.length !== 2 || labels.length !== 2) out.push(`${pins.length} pins, ${labels.length} labels`);
    for (const x of [...pins, ...labels]) {
      for (const c of controls) if (x.r.left < c.r.right && c.r.left < x.r.right && x.r.top < c.r.bottom && c.r.top < x.r.bottom) out.push(`${x.name} under ${c.name}`);
      if (x.r.left < here.left || x.r.right > here.right || x.r.top < here.top || x.r.bottom > here.bottom) out.push(`${x.name} off the map`);
    }
    return out;
  });

for (const [name, width, height] of [["iphone", 393, 852], ["desktop", 1440, 900]] as const) {
  for (const [dir, from, to] of TRIPS) {
    test(`@webkit ${name}: the ends of a trip to the ${dir} are clear of the map's controls`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: name === "iphone" ? 3 : 2, colorScheme: "dark" });
      const page = await ctx.newPage();
      await open(page, from, to);
      await expect(page.locator("[data-radar-chip]")).toBeVisible();
      await quiet(page);
      if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `map-fit-${dir}-${name}.png`) });
      await expect.poll(() => covered(page)).toEqual([]);
      await ctx.close();
    });
  }
}
