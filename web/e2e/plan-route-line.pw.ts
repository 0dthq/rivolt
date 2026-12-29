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
  });
}

test("a line the map asks for avoids what the plan avoids", async ({ page }) => {
  const asked = await openSaved(page, DEMO_PLAN, { route_preferences: { avoid_tolls: true, avoid_ferries: true, avoid_highways: false } }, (r) =>
    ok(r, { trip: { legs: [{ shape: roadLine([[34.05, -118.24], [35, -117.5], [36.17, -115.14]]) }] } }));
  await drawn(page);
  expect(asked[0].costing_options).toEqual({ auto: { use_tolls: 0, use_ferry: 0 } });
  expect(asked[0].locations.every((l) => l.type === "break")).toBe(true);
});
