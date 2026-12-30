import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// Share this trip as a receipt (design key trip_receipt): the Saved tab's Share opens an image made on the device, never the link sheet. It
// starts Private; the user adds places, the map, exact figures and the cost, and the choice is kept on the device.
const j = (b: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [] };
const RECEIPT = {
  tz: "America/Los_Angeles", start_soc: 90, start: "Pasadena area", end: "Las Vegas area",
  rows: [
    { kind: "drive", from: "Pasadena area", to: "Example Fast Charge", dist_m: 160934, dur_s: 6000, from_soc: 90, to_soc: 41, rounded: true },
    { kind: "charge", name: "Example Fast Charge · Barstow", dur_s: 1080, from_soc: 41, to_soc: 80, max_kw: 250 },
    { kind: "drive", from: "Example Fast Charge", to: "Las Vegas area", dist_m: 241401, dur_s: 8400, from_soc: 80, to_soc: 30, rounded: true },
  ],
  totals: { dist_m: 402335, drive_s: 14400, charge_s: 1080, stops: 1, arrival_soc: 30 },
  sketch: ["_p~iF~ps|U_ulLnnqC"],
};

// The receipt is made of a one-day plan with its route line; the stub plan carries none, so the saved trip is given one.
const WITH_LINE = { ...DEMO_PLAN, Routes: [{ ...DEMO_PLAN.Routes[0], Geometry: "_p~iF~ps|U_ulLnnqC", GeometryPrecision: 6 }, ...DEMO_PLAN.Routes.slice(1)] };

async function open(page: Page, key: boolean, plan: unknown = WITH_LINE) {
  await stubApi(page, { tripShare: true, designPreview: key ? ["trip_receipt"] : [] });
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Home to Denver", inputs: INPUTS, plan, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  const bodies: { sketch: boolean; metric: boolean; exact: boolean; departure: boolean; viewer_tz: string }[] = [];
  await page.route("**/api/trips/saved/st-a/receipt", (r) => {
    const asked = r.request().postDataJSON() as (typeof bodies)[number];
    bodies.push(asked);
    return r.fulfill(j(asked.departure ? { ...RECEIPT, depart_at: "2026-11-21T15:00:00Z", depart_tz: "America/Denver", totals: { ...RECEIPT.totals, arrive_at: "2026-11-21T21:00:00Z" } } : RECEIPT));
  });
  let links = 0;
  await page.route("**/api/trips/saved/st-a/share*", (r) => { links++; return r.fulfill(j({ links: [] })); });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  return { bodies, links: () => links };
}

test("Share on a saved trip opens the receipt, not the link sheet: Private first, then what the user picked @webkit", async ({ page }) => {
  const { bodies, links } = await open(page, true);
  const share = page.getByTestId("trip-share-open");
  const box = await share.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  await share.click();
  const sheet = page.getByTestId("trip-receipt-sheet");
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId("trip-share-sheet")).toHaveCount(0);
  const card = sheet.getByTestId("trip-receipt-canvas");
  await expect(sheet.getByRole("button", { name: "Private" })).toHaveAttribute("aria-pressed", "true");
  await expect(sheet.getByTestId("trip-receipt-says")).toContainText("No places and no map.");
  await expect(card).toHaveAttribute("aria-label", /DRIVE · ~100 mi/);
  await expect(card).not.toHaveAttribute("aria-label", /area|Example|Home to Denver|Route map/);
  expect(bodies.map((b) => [b.exact, b.departure])).toEqual([[false, false]]);
  expect(bodies[0].viewer_tz).toMatch(/./);
  await expect(card).not.toHaveAttribute("aria-label", /Leave|Arrive|Nov|\d:\d\d/);
  await expect(sheet.getByTestId("trip-receipt-says")).toHaveText(/^Shows distances and times, /);
  await sheet.getByRole("button", { name: "Full details" }).click();
  await expect.poll(() => bodies.map((b) => [b.exact, b.departure])).toEqual([[false, false], [true, true]]);
  await expect(card).toHaveAttribute("aria-label", /Leave Sat, Nov 21 · 8:00\sAM\sMST/);
  await expect(sheet.getByTestId("trip-receipt-says")).toHaveText(/^Shows your departure day and time, arrival time, /);
  for (const k of ["name", "places", "map", "exact", "cost"]) await expect(sheet.getByTestId(`trip-card-${k}`)).toBeChecked();
  await expect(card).toHaveAttribute("aria-label", /Home to Denver.*Route map.*Pasadena area → Las Vegas area.*Charging cost \(estimate\)/);
  await expect(sheet.getByTestId("trip-receipt-says")).toContainText("start and destination areas, chargers and estimated charging cost");
  await sheet.getByTestId("trip-card-places").uncheck();
  await expect(card).not.toHaveAttribute("aria-label", /area|Example/);
  // One part off is no longer Full details: the departure goes with it.
  await expect(card).toHaveAttribute("aria-label", /DRIVE/);
  await expect(card).not.toHaveAttribute("aria-label", /Leave|Arrive|Nov|\d:\d\d/);
  await expect(sheet.getByTestId("trip-receipt-says")).toHaveText(/^Shows the trip name as you saved it, exact distances and times, /);
  expect(bodies.at(-1)).toMatchObject({ exact: true, departure: false });
  await expect(sheet.getByRole("button", { name: "Save image" })).toBeEnabled();
  const dl = page.waitForEvent("download");
  await sheet.getByRole("button", { name: "Save image" }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe("rivolt-trip-plan.png");
  if (process.env.RECEIPT_EXPORT) await file.saveAs(process.env.RECEIPT_EXPORT);
  await page.screenshot({ path: "e2e/__screenshots__/trip-receipt-sheet.png" });
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  // Reopened: the last choice.
  await share.click();
  await expect(sheet.getByTestId("trip-card-places")).not.toBeChecked();
  await expect(sheet.getByTestId("trip-card-map")).toBeChecked();
  expect(links()).toBe(0);
});

test("a cost switch that was on stays on when another is tapped while the receipt loads", async ({ page }) => {
  await open(page, true);
  const share = page.getByTestId("trip-share-open");
  await share.click();
  await page.getByTestId("trip-card-cost").check();
  await page.reload();
  await page.route("**/api/trips/saved/st-a/receipt", () => {}); // never answers
  await page.getByRole("tab", { name: "Saved" }).click();
  await share.click();
  await expect(page.getByTestId("trip-card-cost")).toBeChecked();
  await page.getByTestId("trip-card-map").check();
  await expect(page.getByTestId("trip-card-cost")).toBeChecked();
});

test("a name the app made from the places picked is not offered for the image", async ({ page }) => {
  await open(page, true);
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "12 Sample St to Denver", inputs: { ...INPUTS, origin: pt("12 Sample St, Chicago, Illinois", 41.88, -87.63) }, plan: WITH_LINE, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.reload();
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByTestId("trip-share-open").click();
  await page.getByRole("button", { name: "Full details" }).click();
  await expect(page.getByTestId("trip-receipt-canvas")).toHaveAttribute("aria-label", /Pasadena area/);
  await expect(page.getByTestId("trip-receipt-canvas")).not.toHaveAttribute("aria-label", /Sample St/);
  await expect(page.getByTestId("trip-card-name")).toHaveCount(0);
});

test("map tiles refused late: the image is ready at once, not after the map's time limit @webkit", async ({ page }) => {
  await open(page, true);
  let refused = 0;
  await page.route("**/api/maps/tiles/**", async (r) => {
    await new Promise((f) => setTimeout(f, 1500)); // well after the map's last frame
    refused++;
    return r.fulfill({ status: 404, body: "" });
  });
  await page.getByTestId("trip-share-open").click();
  const sheet = page.getByTestId("trip-receipt-sheet");
  await sheet.getByRole("button", { name: "Full details" }).click();
  await expect(sheet.getByRole("button", { name: "Save image" })).toBeEnabled({ timeout: 6000 });
  expect(refused).toBeGreaterThan(0);
});

test("without the key Share still opens the link sheet", async ({ page }) => {
  await open(page, false);
  await page.getByTestId("trip-share-open").click();
  await expect(page.getByTestId("trip-share-sheet")).toBeVisible();
  await expect(page.getByTestId("trip-receipt-sheet")).toHaveCount(0);
});

test("a trip the server cannot make a receipt of has no Share (multi-day, or no route line)", async ({ page }) => {
  await open(page, true, { kind: "multiday", days: [WITH_LINE, WITH_LINE] });
  await expect(page.getByTestId("trip-share-open")).toHaveCount(0);
  await page.unroute("**/api/trips/saved");
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Home to Denver", inputs: INPUTS, plan: DEMO_PLAN, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.reload();
  await page.getByRole("tab", { name: "Saved" }).click();
  await expect(page.getByText("Home to Denver")).toBeVisible();
  await expect(page.getByTestId("trip-share-open")).toHaveCount(0);
});

test("a 409 from the server leaves the reason and Close, no switches", async ({ page }) => {
  await open(page, true);
  await page.route("**/api/trips/saved/st-a/receipt", (r) => r.fulfill(j({ error: "unsupported", code: "unsupported" }, 409)));
  await page.getByTestId("trip-share-open").click();
  const sheet = page.getByTestId("trip-receipt-sheet");
  await expect(sheet.getByTestId("trip-receipt-error")).toBeVisible();
  await expect(sheet.getByTestId("trip-card-map")).toHaveCount(0);
  await expect(sheet.getByTestId("trip-receipt-says")).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Save image" })).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);
});
