import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";
import { SERVICE_PROBLEMS } from "./service-fixture";
import { quiet } from "./settle";

// iPhone Safari zooms the page in when a field under 16 px gets the focus, and leaves it zoomed. On a touch screen every text field, dropdown
// and text area is therefore 16 px (index.css), its value still fits in it, and the page doesn't scroll sideways. With a mouse nothing changes.
// SHOTS_DIR keeps the pictures.
const SHOTS = process.env.SHOTS_DIR;
const FIELDS = "input:not([type=checkbox], [type=radio], [type=range], [type=file]), select, textarea";
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const VEHICLES = ["Sample R1S Quad Max", "Second sample truck"].map((name, i) => ({ id: `veh-sample-${i + 1}`, vin: `SAMPLE000000000${i + 1}`, name, model: "R1S", pack_kwh: 135 }));

// What is wrong with the fields on the page now, in words; and how many there are.
const look = (page: Page) => page.evaluate((sel) => {
  const cv = document.createElement("canvas").getContext("2d")!, wrong: string[] = [], sizes: number[] = [];
  for (const e of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(sel)) {
    if (!e.getClientRects().length) continue;
    const c = getComputedStyle(e), size = parseFloat(c.fontSize), name = e.getAttribute("aria-label") || e.id || e.closest("label")?.innerText || e.getAttribute("placeholder") || e.tagName;
    sizes.push(size);
    if (size < 16) wrong.push(`${name}: ${size} px`);
    // A date or time draws its own parts: its room is compared with the width it would take by itself.
    if (/date|time|month/.test(e.type)) {
      const own = e.cloneNode() as HTMLInputElement;
      own.style.cssText = "position:absolute;width:max-content;min-width:0;max-width:none";
      own.value = e.value;
      e.after(own);
      if (own.offsetWidth > e.offsetWidth + 1) wrong.push(`${name}: the date or time needs ${own.offsetWidth} px and has ${e.offsetWidth}`);
      own.remove();
    }
    const text = e instanceof HTMLInputElement && !/date|time|month/.test(e.type) ? e.value || e.placeholder : e instanceof HTMLSelectElement ? (e.selectedOptions[0]?.text ?? "") : "";
    cv.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    const need = cv.measureText(c.textTransform === "uppercase" ? text.toUpperCase() : text).width, room = e.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight) - (e instanceof HTMLSelectElement ? 16 : 0); // 16: the arrow
    const form = e.closest("form");
    if (form && form.scrollWidth > form.clientWidth + 1) wrong.push(`${name}: its row needs ${form.scrollWidth} px and has ${form.clientWidth}`);
    const m = cv.measureText("Ag"), tall = m.fontBoundingBoxAscent + m.fontBoundingBoxDescent;
    if (tall > e.clientHeight + 1) wrong.push(`${name}: the text is ${Math.round(tall)} px high in ${e.clientHeight}`);
    if (need > room + 1) wrong.push(`${name}: "${text}" needs ${Math.round(need)} px and has ${Math.round(room)}`);
  }
  const d = document.documentElement;
  if (d.scrollWidth > d.clientWidth) wrong.push(`the page is ${d.scrollWidth} px wide on ${d.clientWidth}`);
  return { sizes, wrong };
}, FIELDS);

// Settings with every card filled in, so none of them is still loading.
const settings = (tab: string) => async (page: Page) => {
  await page.addInitScript(() => {
    const sub = { endpoint: "https://push.test/device-1", toJSON: () => ({ endpoint: "https://push.test/device-1", keys: { p256dh: "a", auth: "b" } }), unsubscribe: async () => true };
    const reg = { pushManager: { getSubscription: async () => sub, subscribe: async () => sub } };
    Object.defineProperty(navigator.serviceWorker, "ready", { get: () => Promise.resolve(reg) });
    // iPhone Safari has neither of these two in a browser tab, only in the app added to the home screen.
    if (!("PushManager" in window)) Object.defineProperty(window, "PushManager", { value: class {} });
    if ("Notification" in window) Object.defineProperty(Notification, "permission", { get: () => "granted" });
    else Object.defineProperty(window, "Notification", { value: { permission: "granted" } });
  });
  await stubApi(page);
  const give = (url: string, body: unknown) => page.route(url, (r) => r.fulfill(j(body)));
  await give("**/api/vehicles/owned", { vehicles: [{ id: "o1", rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S" }] });
  await give(`**/api/vehicles/${VEHICLE_ID}/profile`, { tire_type: "all_season", wheel_inches: 21, accessories: [], default_extra_load_lb: 1200, tire_placard_psi: 48 });
  await give(`**/api/vehicles/${VEHICLE_ID}/lease*`, { start_date: "2024-11-03", end_date: "2027-11-03", start_odometer_mi: 12, allowed_miles_total: 36000, overage_per_mile: 0.25, currency: "USD" });
  await give("**/api/settings/charging/offpeak", { tz: "America/Chicago", windows: [{ days: "weekdays", start: "23:00", end: "07:00", rate: 0.0825, label: "Super off-peak" }] });
  await give("**/api/push/status", { enabled: true, subscription_count: 1 });
  await give("**/api/push/vapid-key", { public_key: "BAAA" });
  await give("**/api/push/device", { preferences: { on_charging_done: true, on_plug_in_reminder: true, on_anomaly: true, on_software_update: true, on_milestones: false } });
  await give("**/api/settings/home-location", { set: true, latitude: 30, longitude: -97, label: "Home" });
  await give("**/api/settings/engagement", { timezone: "", timezone_stored: false, weekly_recap: false, plug_threshold_pct: 40, plug_remind_at: "20:00" });
  await page.goto(`/settings?tab=${tab}`);
  if (tab === "charging") await page.getByRole("button", { name: "+ Add network" }).click();
};
// The page, how many fields it shows, and how to get there.
const PAGES: [string, number, (page: Page) => Promise<unknown>][] = [
  ["sign-in", 2, async (page) => {
    await stubApi(page, { signedIn: false });
    await page.route("**/api/auth/hydra/login?*", (r) => r.fulfill(j({ challenge: "ch1", client_id: "rivolt", client_name: "Rivolt", requested_scope: ["openid"] })));
    await page.goto("/auth/hydra/login?login_challenge=ch1");
  }],
  ["sign-up", 1, async (page) => { await stubApi(page, { signedIn: false, demo: true, designPreview: ["signup_v2"] }); await page.goto("/signup"); }],
  ["connect Rivian", 2, async (page) => { await stubApi(page, { rivian: "disconnected" }); await page.goto("/settings?tab=account"); }],
  ["planner", 2, async (page) => { await stubApi(page); await page.goto("/trips/plan"); }],
  ["planner, open", 1, async (page) => {
    await stubApi(page);
    await page.route("**/api/geocode*", (r) => r.fulfill(j([{ name: "Omaha", admin1: "US", country: "", latitude: 41.26, longitude: -95 }])));
    await page.route("**/api/trips/plan", (r) => r.fulfill(j(DEMO_PLAN)));
    await page.goto("/trips/plan");
    const bar = page.locator("[data-plan-bar]");
    await bar.locator("[data-plan-field][data-heading='From']").getByRole("button", { name: /Home/ }).click();
    await bar.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill("Omaha");
    await page.getByRole("button", { name: /Omaha/ }).first().click();
    await page.locator("[data-plan-form]").locator("summary, button").filter({ hasText: "More options" }).click();
    await expect(page.getByLabel(/Target arrival SoC/)).toBeVisible();
  }],
  ["planner, a night", 4, async (page) => {
    await stubApi(page);
    await page.route("**/api/geocode*", (r) => r.fulfill(j([{ name: "Sample Lake Campground", latitude: 41, longitude: -90, country: "US", admin1: "Iowa" }])));
    await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Chicago to Denver", inputs: { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [] }, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /Chicago to Denver/ }).click();
    await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
    const bar = page.locator("[data-plan-bar]");
    await bar.getByRole("button", { name: "+ Add an overnight" }).click();
    await bar.getByPlaceholder("Search city or place…").fill("Sample Lake");
    await page.getByRole("button", { name: /Sample Lake Campground/ }).first().click();
    await expect(page.getByLabel("Planned power in kW").first()).toBeVisible();
  }],
  ["planner, save", 1, async (page) => {
    await PAGES[4][2](page);
    await page.getByRole("button", { name: /^Plan/ }).last().click();
    await page.locator("[data-save-trip]").getByRole("button", { name: "Save trip" }).click();
  }],
  ["share a trip", 2, async (page) => {
    await stubApi(page, { tripShare: true });
    await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Home to Denver", inputs: { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [] }, plan: DEMO_PLAN, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /^Share/ }).first().click();
  }],
  ["service report", 2, async (page) => {
    await stubApi(page);
    await page.route("**/api/service/enabled", (r) => r.fulfill(j({ prep: true })));
    await page.route("**/api/service-prep/**", (r) => r.fulfill(j(SERVICE_PROBLEMS)));
    await page.goto("/truck/service");
  }],
  ["two trucks", 1, async (page) => { await stubApi(page, { nowEndpoint: true }); await page.route("**/api/vehicles", (r) => r.fulfill(j(VEHICLES))); await page.goto("/truck"); }],
  ["a charge's prices", 3, async (page) => { await stubApi(page); await page.goto("/charges/charge-1"); }],
  ["Settings, security", 6, settings("security")],
  ["Settings, a passkey renamed", 7, async (page) => {
    await stubApi(page);
    await page.route("**/api/auth/me", (r) => r.fulfill(j({ authenticated: true, user_id: "u1", username: "owner", role: "user", onboarding_completed: true, passkeys: true })));
    await page.route("**/api/auth/passkeys", (r) => r.fulfill(j({ max: 10, passkeys: [{ id: "pk1", label: "Sample phone", synced: true, created_at: "2026-10-17T00:00:00Z", last_used_at: null }] })));
    await page.goto("/settings?tab=security");
    await page.locator("[data-passkey-row]").getByRole("button", { name: "Rename" }).click();
  }],
  ["Settings, vehicle", 16, settings("vehicle")],
  ["Settings, charging", 12, settings("charging")],
  ["Settings, planner", 7, settings("planner")],
  ["Settings, notifications", 2, settings("notifications")],
  ["Settings, data", 3, settings("data")],
  ["lease calculator", 7, async (page) => { await stubApi(page, { signedIn: false }); await page.goto("/lease-calculator"); }],
  ["charging cost", 8, async (page) => { await stubApi(page, { signedIn: false }); await page.goto("/charging-cost"); }],
];

for (const scheme of ["dark", "light"] as const) {
  test.describe(`on a phone, ${scheme}`, () => {
    test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true, colorScheme: scheme });
    for (const [name, count, open] of PAGES) {
      test(`${name}: every field is 16 px and shows its value`, async ({ page }) => {
        await open(page);
        await expect(page.locator(FIELDS).filter({ visible: true })).toHaveCount(count);
        await quiet(page, { stillFor: 800 });
        const { sizes, wrong } = await look(page);
        expect(sizes).toHaveLength(count);
        if (SHOTS) {
          // Not a full-page picture: that one is taken without the touch screen, so with the mouse's sizes.
          await page.setViewportSize({ width: 393, height: Math.min(4000, await page.evaluate(() => document.documentElement.scrollHeight)) });
          await quiet(page);
          await page.screenshot({ path: path.join(SHOTS, `${name.replace(/\W+/g, "-")}-${scheme}.png`) });
        }
        expect(wrong).toEqual([]);
      });
    }
  });
}

test("with a mouse the fields keep their own sizes", async ({ page }) => {
  await stubApi(page);
  await page.goto("/charges/charge-1");
  await expect(page.locator(FIELDS).filter({ visible: true }).first()).toBeVisible();
  expect(new Set((await look(page)).sizes)).toEqual(new Set([14]));
});
