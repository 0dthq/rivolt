import { expect, test, type Page } from "@playwright/test";
import { e2eNow } from "./clock";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";
import { quiet, stillPicture } from "./settle";

// What changes while a phone has taken the map's WebGL context must be on the map when it comes back: not what was on it before. Each case runs
// once without the loss and once with it, and the two pictures must match. Made-up drive and trip.
const lose = (page: Page) => page.locator(".maplibregl-map canvas").first().evaluate((c: HTMLCanvasElement) => {
  const ext = (c.getContext("webgl2") ?? c.getContext("webgl"))!.getExtension("WEBGL_lose_context")!;
  (window as unknown as { lost: unknown }).lost = ext;
  ext.loseContext();
});
const restore = (page: Page) => page.evaluate(() => (window as unknown as { lost: { restoreContext: () => void } }).lost.restoreContext());

// The share of pixels that differ between two pictures of one size; 1 when the sizes differ.
const differ = (page: Page, a: Buffer, b: Buffer) => page.evaluate(async ([x, y]) => {
  const read = async (s: string) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
    c.drawImage(img, 0, 0);
    return c.getImageData(0, 0, img.width, img.height);
  };
  const [p, q] = [await read(x), await read(y)];
  if (p.width !== q.width || p.height !== q.height) return 1;
  let n = 0;
  for (let i = 0; i < p.data.length; i += 4) if (Math.abs(p.data[i] - q.data[i]) + Math.abs(p.data[i + 1] - q.data[i + 1]) + Math.abs(p.data[i + 2] - q.data[i + 2]) > 40) n++;
  return n / (p.data.length / 4);
}, [a.toString("base64"), b.toString("base64")]);

// drive() holds the road match back until the test lets it through: not a request to wait for.
const ROAD_MATCH = /\/api\/maps\/valhalla\//;

const picture = async (page: Page) => {
  await page.mouse.move(0, 0); // a marker under the pointer is drawn hovered
  return stillPicture(page, page.locator(".maplibregl-map").first(), { held: ROAD_MATCH });
};

// A 1x1 opaque red tile: radar that is on covers the map, so a layer left behind cannot be missed.
const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC", "base64");

async function radarOffTrip(page: Page, lost: boolean) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/config", (r) => r.fulfill({ json: { features: { trip_planner_enabled: true, landing_enabled: false, demo_enabled: false, signup_enabled: true }, impersonation: { disabled: true }, design_preview: ["plan_v2"], tiles: { url: "/api/maps/tiles/us.pmtiles", chargers_url: "", glyphs_url: "/api/maps/glyphs/{fontstack}/{range}.pbf", dem_url: "/api/maps/dem/{z}/{x}/{y}.png", dem_minzoom: 3, dem_maxzoom: 10, radar_url: "/api/maps/radar/{z}/{x}/{y}.png", radar_frame_url: "/api/maps/radar/frame", radar_minzoom: 3, radar_maxzoom: 9 } } }));
  await page.route("**/api/maps/radar/frame", (r) => r.fulfill({ json: { frame_unix: Math.floor(e2eNow() / 1000) - 300 } }));
  await page.route(/\/api\/maps\/radar\/\d+\//, (r) => r.fulfill({ contentType: "image/png", body: RED }));
  const inputs = { origin: { lat: 34.05, lon: -118.24, label: "Los Angeles" }, destination: { lat: 36.17, lon: -115.14, label: "Las Vegas" }, extra_stops: [], overnight_flags: [] };
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Weekend trip", inputs, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }] }));
  await page.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Weekend trip/ }).click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  const chip = page.getByRole("button", { name: "Radar", exact: true }).first();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  const on = await picture(page);
  if (lost) await lose(page);
  await quiet(page);
  await chip.click();
  await quiet(page);
  if (lost) await restore(page);
  return { on, off: await picture(page) };
}

async function drive(page: Page, lost: boolean, change: (answer: () => void) => Promise<void>) {
  const start = e2eNow() - 3 * 3_600_000;
  await stubApi(page);
  let answer = () => {};
  const held = new Promise<void>((r) => { answer = r; });
  await page.route("**/api/maps/valhalla/**", async (r) => { await held; await r.fulfill({ status: 500, body: "{}" }); });
  await page.route("**/api/drives?**", (r) => r.fulfill({ json: [{ ID: "drive-1", VehicleID: VEHICLE_ID, StartedAt: new Date(start).toISOString(), EndedAt: new Date(start + 1_800_000).toISOString(), StartSoCPct: 80, EndSoCPct: 70, StartOdometerMi: 5000, EndOdometerMi: 5020, DistanceMi: 20, StartLat: 10, StartLon: 10, EndLat: 10.192, EndLon: 10.192, MaxSpeedMph: 78, AvgSpeedMph: 40, EnergyUsedKWh: 8, Source: "live" }] }));
  await page.route("**/api/samples**", (r) => r.fulfill({ json: Array.from({ length: 121 }, (_, i) => ({ VehicleID: VEHICLE_ID, At: new Date(start + i * 15_000).toISOString(), BatteryLevelPct: 80 - i * 0.083, RangeMi: 250, OdometerMi: 5000 + i / 6, Lat: 10 + i * 0.0016, Lon: 10 + i * 0.0016, SpeedMph: 40, ShiftState: "D", ChargingState: "", ChargerPowerKW: 0, ChargeLimitPct: 80, InsideTempC: 21, OutsideTempC: 11, DriveNumber: 1, ChargeNumber: 0, Source: "live" })) }));
  await page.goto("/drives/drive-1");
  await expect(page.locator("[data-map-drawn]").first()).toBeAttached();
  await quiet(page, { held: ROAD_MATCH });
  if (lost) await lose(page);
  await quiet(page, { held: ROAD_MATCH });
  await change(answer);
  await quiet(page, { held: ROAD_MATCH });
  if (lost) await restore(page);
  return picture(page);
}

const roadMatchDrive = (page: Page, lost: boolean) => drive(page, lost, async (answer) => {
  const answered = page.waitForResponse(ROAD_MATCH);
  answer();
  await answered;
});
const narrowedDrive = (page: Page, lost: boolean) => drive(page, lost, () => page.setViewportSize({ width: 420, height: 720 }));

const twice = async <T>(page: Page, run: (p: Page, lost: boolean) => Promise<T>) => {
  const other = await page.context().newPage();
  const want = await run(other, false);
  await other.close();
  return { want, got: await run(page, true) };
};

test("radar turned off while the context is lost stays off", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { want, got } = await twice(page, radarOffTrip);
  expect(await differ(page, want.on, want.off)).toBeGreaterThan(0.2); // the radar was there to see
  expect(await differ(page, want.off, got.off)).toBeLessThan(0.02); // a stop's label may sit on the other side of its pin
  expect(errors).toEqual([]);
});

test("a road match that arrives while the context is lost leaves the drive's map whole", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const { want, got } = await twice(page, roadMatchDrive);
  expect(await differ(page, want, got)).toBeLessThan(0.002);
  expect(errors).toEqual([]);
});

test("a drive's map narrowed while the context is lost is fitted again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const other = await page.context().newPage();
  await other.setViewportSize({ width: 1280, height: 720 });
  const want = await narrowedDrive(other, false);
  await other.close();
  expect(await differ(page, want, await narrowedDrive(page, true))).toBeLessThan(0.002);
});
