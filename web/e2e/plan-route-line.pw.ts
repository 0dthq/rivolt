import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page, type Route } from "@playwright/test";
import { DEMO_PLAN, DEMO_PRESETS, roadLine, stubApi, withLine } from "./stub";

// The road line on the planner's map is the one the plan came with. A plan without one shows its stops and says the route is being drawn, and says
// so when it cannot be; straight legs are never drawn.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const ok = (r: Route, body: unknown) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openSaved(page: Page, plan: unknown, inputs: object = {}, onRoute?: (r: Route) => unknown) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  const asked: { costing_options?: unknown; locations: { type: string }[] }[] = [];
  await page.route("**/api/maps/valhalla/route", (r) => { asked.push(r.request().postDataJSON()); return onRoute ? onRoute(r) : r.fallback(); });
  const t = DEMO_PRESETS[0];
  await page.route("**/api/trips/saved", (r) => ok(r, [{ id: "st-line", name: t.name, inputs: { ...t.inputs, ...inputs }, plan, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }]));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /LA to Las Vegas/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-map-canvas] .maplibregl-marker").first()).toBeVisible();
  return asked;
}
const day = (index: number, from: string, to: string, night?: string) => ({
  index, plan: withLine(DEMO_PLAN), depart_at: `2026-11-1${7 + index}T16:00:00Z`, arrive_at: `2026-11-1${7 + index}T20:00:00Z`,
  start: { latitude: 36.17, longitude: -115.14, label: from }, end: { latitude: 34.05, longitude: -118.24, label: to },
  departure_soc: 80, arrival_soc: 24, destination_reached: true, costs: DEMO_PLAN.costs, soc_below_limit: false,
  ...(night ? { overnight: { name: night, parked_hours: 11, l2_kw: 7, added_kwh: 52, post_charge_soc_pct: 80, capped: true } } : {}),
});
const drawn = (page: Page) => expect(page.locator("[data-map-canvas]")).toHaveAttribute("data-map-drawn", /^[1-9]/);
const notDrawn = (page: Page) => expect(page.locator("[data-map-canvas]")).toHaveAttribute("data-map-drawn", "0");

for (const width of [393, 1280]) {
  test.describe(width < 500 ? "phone 393 px" : "desktop 1280 px", () => {
    test.use({ viewport: { width, height: 852 } });

    test("the plan's own line is drawn and no other is asked for", async ({ page }) => {
      const asked = await openSaved(page, withLine(DEMO_PLAN));
      await drawn(page);
      await expect(page.locator("[data-route-line]")).toHaveCount(0);
      expect(asked).toHaveLength(0);
    });

    test("a plan without a line says the route is being drawn, then draws it", async ({ page }) => {
      let go = () => {};
      const wait = new Promise<void>((res) => { go = res; });
      await openSaved(page, DEMO_PLAN, {}, async (r) => { await wait; return r.fallback(); });
      const note = page.locator("[data-route-line='drawing']");
      await expect(note).toHaveText("Drawing the route");
      await expect(note).toBeInViewport();
      await notDrawn(page);
      await page.screenshot({ path: path.join(SHOTS, `plan-route-line-drawing-${width}.png`) });
      go();
      await drawn(page);
      await expect(page.locator("[data-route-line]")).toHaveCount(0);
    });

    test("a route service that fails is said, and Try again asks again", async ({ page }) => {
      let fail = true;
      const asked = await openSaved(page, DEMO_PLAN, {}, (r) => (fail ? r.fulfill({ status: 502, body: "" }) : r.fallback()));
      const note = page.locator("[data-route-line='failed']");
      await expect(note).toContainText("The route line couldn't be loaded. The map shows the stops.");
      await notDrawn(page);
      await page.screenshot({ path: path.join(SHOTS, `plan-route-line-failed-${width}.png`) });
      fail = false;
      await note.getByRole("button", { name: "Try again" }).click();
      await drawn(page);
      expect(asked).toHaveLength(2);
    });

    test("a changed plan takes the saved trip's line off the map until the new one is there", async ({ page }) => {
      await openSaved(page, withLine(DEMO_PLAN));
      await drawn(page);
      let go = () => {};
      const wait = new Promise<void>((res) => { go = res; });
      await page.route("**/api/trips/plan", async (r) => { await wait; return ok(r, withLine(DEMO_PLAN)); });
      const update = page.getByRole("button", { name: "Update plan" });
      await page.getByText("Edit", { exact: true }).click();
      await update.click();
      await expect(page.locator("[data-map-canvas]")).toHaveCount(0);
      // A phone has no empty map to say it in: there the open form shows the button at work.
      if (width === 393) await expect(page.locator("[data-plan-submit] .animate-spin")).toBeVisible();
      else await expect(page.getByText("Planning your route…")).toBeVisible();
      go();
      await drawn(page);
    });

    // The old route is gone, so the form is all that is left of the change: it keeps every part of it.
    for (const night of [false, true]) test(`a changed plan that fails keeps the whole change in the form, and one tap plans it again${night ? ", with a night" : ""}`, async ({ page }) => {
      const stop = (label: string, lat: number, lon: number) => ({ label, lat, lon });
      await openSaved(page, withLine(DEMO_PLAN), { extra_stops: [stop("Barstow", 34.9, -117.02), stop("Baker", 35.27, -116.07)], overnight_flags: [false, night] });
      await drawn(page);
      const sent: object[] = [];
      let fail = true;
      await page.route(night ? "**/api/trips/plan-multiday" : "**/api/trips/plan", (r) => {
        sent.push(r.request().postDataJSON());
        if (fail) return r.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "planner did not answer" }) });
        return ok(r, night ? { days: [day(1, "Las Vegas", "Baker", "Baker"), day(2, "Baker", "Los Angeles")], total: { distance_meters: 434_000, drive_duration_sec: 15_600, charging_duration_sec: 1_500 } } : withLine(DEMO_PLAN));
      });
      await page.getByText("Edit", { exact: true }).click();
      await page.getByRole("button", { name: "Swap From and To" }).click();
      const more = page.getByRole("button", { name: /More options/ });
      const openMore = async () => { if ((await more.getAttribute("aria-expanded")) !== "true") await more.click(); };
      await openMore();
      await page.getByRole("button", { name: /^remove stop \d+: Barstow/ }).click();
      await page.getByRole("button", { name: "Tomorrow 8am" }).click();
      const leaves = page.getByRole("group", { name: "Departure" });
      const when = await leaves.innerText();
      await page.getByLabel("Starting SoC", { exact: true }).fill("64");
      await page.getByLabel("Target arrival SoC %").fill("33");
      const go = page.locator("[data-plan-submit] button").first();
      await go.click();
      await expect(page.locator("[data-plan-submit-error]")).toBeInViewport();
      await expect(page.locator("[data-map-canvas]")).toHaveCount(0);

      await openMore();
      const form = page.locator("[data-plan-form]");
      const text = (await form.innerText()).replace(/\s+/g, " ");
      expect(text.indexOf("Las Vegas")).toBeLessThan(text.indexOf("Los Angeles"));
      expect(text).toContain("Baker");
      expect(text).not.toContain("Barstow");
      expect(await leaves.innerText()).toBe(when);
      await expect(page.getByLabel("Starting SoC", { exact: true })).toHaveValue("64");
      await expect(page.getByLabel("Target arrival SoC %")).toHaveValue("33");
      await page.screenshot({ path: path.join(SHOTS, `plan-route-line-replan-failed-${night ? "night-" : ""}${width}.png`) });

      fail = false;
      const before = sent.length;
      await go.click();
      if (night) await expect(page.getByText("2-day trip: Las Vegas → Los Angeles")).toHaveCount(1);
      else await drawn(page);
      await expect(page.locator("[data-plan-submit-error]")).toHaveCount(0);
      expect(sent[before]).toEqual(sent[0]);
      expect(sent[0]).toMatchObject({ starting_soc: 64 });
    });
  });
}

test("a line the map asks for avoids what the plan avoids", async ({ page }) => {
  const asked = await openSaved(page, DEMO_PLAN, { route_preferences: { avoid_tolls: true, avoid_ferries: true, avoid_highways: false } }, (r) =>
    ok(r, { trip: { legs: [{ shape: roadLine([[34.05, -118.24], [35, -117.5], [36.17, -115.14]]) }] } }));
  await drawn(page);
  expect(asked[0].costing_options).toEqual({ auto: { use_tolls: 0, use_ferry: 0 } });
  expect(asked[0].locations.every((l) => l.type === "break")).toBe(true);
});
