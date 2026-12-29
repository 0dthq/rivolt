import { expect, test } from "@playwright/test";
import { stubApi, VEHICLE_ID } from "./stub";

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
      await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [] }));
      await page.route("**/api/trips/start/*", (r) => r.fulfill({ json: { position: { lat: 41.2, lon: -100.5, at: "2026-10-12T16:00:00Z" } } }));
      await page.route("**/api/auth/me", (r) => r.fulfill({ json: { user_id: "u-sample", username: "sample@example.com", role: "user", plan: "pro", plan_source: "trial", plan_phase: "trial", billing_enabled: true } }));
      let dismissed = false;
      await page.route("**/api/pro/prompts/plan_offer/dismiss", (r) => {
        dismissed = true;
        return r.fulfill({ status: 204 });
      });
      await page.goto("/");
      const card = page.locator("[data-plan-offer]");
      await expect(card).toBeVisible();
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/offer-${name}-${scheme}.png` });
      await card.getByRole("button", { name: "Hide this" }).click();
      await expect(card).toHaveCount(0);
      expect(dismissed).toBe(true);
      await ctx.close();
    });
  }
}
