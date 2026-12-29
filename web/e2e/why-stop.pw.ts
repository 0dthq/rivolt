import { expect, test } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A charging stop says what it is for, on the planner and on a shared trip. All places and figures are made up.
const SHOTS = process.env.SHOTS_DIR;
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Los Angeles", 34.05, -118.24), destination: pt("Las Vegas", 36.17, -115.14), extra_stops: [], overnight_flags: [] };
const SHARED = {
  version: 1, title: "Weekend trip", planned_at: "2026-11-13T10:00:00Z", tz: "America/Los_Angeles", start_soc: 90,
  totals: { distance_m: 434000, drive_s: 13200, charge_s: 1500, arrival_soc: 31 },
  start: { label: "Start area", lat: 34.05, lon: -118.25 }, end: { label: "Destination area", lat: 36.15, lon: -115.15 },
  stops: [{ kind: "charger", name: "Sample Fast Charge, Barstow", lat: 34.9, lon: -117.02, at_m: 215000, arrive_soc: 38, depart_soc: 65, charge_s: 1500, max_kw: 200 }],
  route: { segments: [] },
};

for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 900 }]] as const) {
    test(`a planned charging stop says what it is for · ${name} · ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await stubApi(page);
      await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Weekend trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
      await page.route("**/api/trips/plan", (r) => r.fulfill(j(DEMO_PLAN)));
      await page.goto("/trips/plan");
      await page.getByRole("tab", { name: "Saved" }).click();
      await page.getByRole("button", { name: /Weekend trip/ }).click();
      await page.getByRole("tab", { name: "Planner" }).click();
      await page.getByRole("button", { name: "Plan trip" }).click();
      const why = page.locator("[data-why-stop]").first();
      await expect(why).toHaveText("Without charging here you wouldn't reach Las Vegas.");
      if (name === "phone") {
        // On a phone the itinerary is in the bottom sheet: open it before looking at a stop.
        await page.getByRole("button", { name: "Trip details: collapsed, expand" }).click();
        await expect(page.locator("[data-plan-sheet]")).toHaveAttribute("data-snap", "half");
      }
      await why.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      await expect(why).toBeInViewport();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/why-plan-${name}-${scheme}.png` });
      await ctx.close();
    });

    test(`a shared trip's stop says the same, from its saved figures · ${name} · ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await stubApi(page, { signedIn: false });
      await page.route("**/api/public/trips/share", (r) => r.fulfill(j(SHARED)));
      await page.goto("/s#abcdefghijklmnopqrstuv");
      const why = page.locator("[data-why-stop]");
      await expect(why).toHaveText("Without charging here you'd reach the destination with 4%.");
      await why.scrollIntoViewIfNeeded();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/why-shared-${name}-${scheme}.png` });
      await ctx.close();
    });
  }
}
