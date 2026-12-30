import { expect, type Page, test } from "@playwright/test";
import { DEMO_PLAN, DEMO_PRESETS, stubApi } from "./stub";

// The itinerary's "FAST · 200 KW" badge is one line, not "FAST ·" over "200 KW", at phone widths up to 393 px.
// The demo trip saved as it is, or with every waypoint under another name, opened with the sheet at full height.
async function openTrip(page: Page, w: number, plan: unknown = DEMO_PLAN) {
  await page.setViewportSize({ width: w, height: 852 });
  await stubApi(page);
  const t = DEMO_PRESETS[0];
  await page.route("**/api/trips/saved", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([{ id: "st-b", name: t.name, inputs: t.inputs, plan, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }]) }),
  );
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /LA to Las Vegas/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await expect(page.locator("[data-plan-sheet]")).toBeVisible();
  const handle = page.locator("[data-plan-sheet-handle]");
  await handle.click();
  await handle.click();
  await expect(page.locator("[data-plan-sheet]")).toHaveAttribute("data-snap", "full");
}

for (const w of [360, 393]) {
  test(`charger badge stays on one line · ${w}px`, async ({ page }) => {
    await openTrip(page, w);
    const badge = page.locator("[data-charger-type]").first();
    await expect(badge).toBeVisible();
    const lines = await badge.evaluate((el) => el.getClientRects().length);
    const h = (await badge.boundingBox())!.height;
    expect(lines).toBe(1);
    expect(h).toBeLessThan(24);
  });
}

test("a badge that wraps under a long charger name lines up with it · 393px @webkit", async ({ page }) => {
  const long = JSON.parse(JSON.stringify(DEMO_PLAN, (k, v) => (k === "Name" && v ? "Sample Casino Travel Plaza Chargers" : v)));
  await openTrip(page, 393, long);
  const badge = page.locator("[data-charger-type]").first();
  await expect(badge).toBeVisible();
  const at = await badge.evaluate((el) => {
    const name = el.parentElement!.getBoundingClientRect();
    const tag = el.getBoundingClientRect();
    return { in: tag.left - name.left, below: tag.top - name.top };
  });
  expect(at.below, "the badge wrapped").toBeGreaterThan(10);
  expect(Math.abs(at.in)).toBeLessThan(1);
});
