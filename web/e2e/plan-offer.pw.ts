import { expect, test } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";
import { quiet } from "./settle";

const SHOTS = process.env.SHOTS_DIR;

// A truck just connected, on the trial, with no drives or charges yet. All figures are made up.
for (const scheme of ["light", "dark"] as const) {
  for (const [name, size] of [["phone", { width: 390, height: 844 }], ["desktop", { width: 1280, height: 860 }]] as const) {
    test(`Now offers a first trip and lets it be hidden · ${name} · ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: size, colorScheme: scheme });
      const page = await ctx.newPage();
      await page.addInitScript(() => window.localStorage.setItem("rivolt.setup.dismissed", "1"));
      await stubApi(page);
      await page.route("**/api/drives*", (r) => (r.request().url().includes("/api/drives/") ? r.fallback() : r.fulfill({ json: [] })));
      await page.route("**/api/charges*", (r) => (r.request().url().includes("/api/charges/") ? r.fallback() : r.fulfill({ json: [] })));
      await page.route(`**/api/vehicles/${VEHICLE_ID}/lease*`, (r) => r.fulfill({ status: 404, json: { error: "no lease" } }));
      // A new truck has no month to total and no nights recorded yet.
      await page.route("**/api/ledger/monthly*", (r) => r.fulfill({ status: 404, json: { error: "none" } }));
      await page.route("**/api/sleep-activity*", (r) => r.fulfill({ json: [] }));
      await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ rivian_vehicle_id: VEHICLE_ID }] } }));
      await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [] }));
      // Slow, so a card that jumped on its arrival would be caught.
      await page.addInitScript(() => {
        (window as unknown as { moved: number[] }).moved = [];
        const watch = () => {
          const w = window as unknown as { moved: number[] };
          const y = document.querySelector("[data-ui-hero]")?.getBoundingClientRect().top;
          if (y !== undefined && w.moved[w.moved.length - 1] !== y) w.moved.push(y);
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      });
      await page.route("**/api/trips/start/*", async (r) => (await new Promise((d) => setTimeout(d, 600)), r.fulfill({ json: { position: { lat: 41.2, lon: -100.5, at: "2026-10-12T16:00:00Z" } } })));
      await page.route("**/api/auth/me", (r) => r.fulfill({ json: { user_id: "u-sample", username: "sample@example.com", role: "user", plan: "pro", plan_source: "trial", plan_phase: "trial", billing_enabled: true } }));
      let dismissed = false;
      await page.route("**/api/pro/prompts/plan_offer/dismiss", (r) => {
        dismissed = true;
        return r.fulfill({ status: 204 });
      });
      await page.goto("/");
      const card = page.locator("[data-plan-offer]");
      await expect(card).toBeVisible();
      await expect(page.locator("[data-first-day]")).toBeVisible();
      await quiet(page);
      const top = async (s: string) => (await page.locator(s).first().boundingBox())!.y;
      const truck = (await page.locator("[data-ui-hero]").first().boundingBox())!;
      const offerTop = await top("[data-plan-offer]");
      expect(offerTop).toBeGreaterThan(truck.y);
      expect(await top("[data-first-day]")).toBeGreaterThan(offerTop);
      // One position from first drawn to now: nothing that arrived later pushed the truck.
      expect(await page.evaluate(() => (window as unknown as { moved: number[] }).moved)).toHaveLength(1);
      // The whole page in one picture, with the tab bar at its foot and not across the middle.
      if (SHOTS) {
        await page.setViewportSize({ width: size.width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
        await page.screenshot({ path: `${SHOTS}/offer-${name}-${scheme}.png` });
      }
      await card.getByRole("button", { name: "Hide this" }).click();
      await expect(card).toHaveCount(0);
      await expect.poll(() => dismissed).toBe(true); // the card goes at the press; the request follows
      await ctx.close();
    });
  }
}
