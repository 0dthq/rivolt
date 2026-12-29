import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// #2560: with no truck connected the Plan trip button is the last thing on a form taller than a short phone's screen (393x760 with Safari's bars). It stays pinned above the tab bar, never behind it.
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
for (const [w, h] of [[393, 760], [393, 852]]) {
  test(`phone ${w}x${h}: no truck, the Plan trip button is fully above the tab bar`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h });
    await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
    await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
    await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
    await page.goto("/trips/plan");
    await expect(page.locator("[data-plan-form]")).toBeVisible();
    const button = page.getByRole("button", { name: "Plan trip" });
    await expect(button).toBeVisible();
    const b = (await button.boundingBox())!;
    const tabs = (await page.locator("nav").last().boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.y + b.height, `button ${b.y}-${b.y + b.height} against the tab bar from ${tabs.y}`).toBeLessThanOrEqual(tabs.y);
  });
}

// iPhone Safari looks for the pinned row in its old place after the keyboard closes until the row is laid out again (usePinnedBar). Chromium
// doesn't have the fault, so this only checks that the row is moved for a moment and then stands where it stood; the touch is tried on a simulator.
test("the pinned Plan trip button is laid out again when the phone's keyboard closes", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 760 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  const seen = await row.evaluate(async (e) => {
    const vv = window.visualViewport!, full = vv.height, out: string[] = [];
    const to = (h: number) => { Object.defineProperty(vv, "height", { value: h, configurable: true }); vv.dispatchEvent(new Event("resize")); out.push(getComputedStyle(e).bottom); };
    to(full - 60); to(full); to(full - 300); to(full); // Safari's own bars, then the keyboard
    for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); // it goes back after two frames, however long they take
    return [...out, getComputedStyle(e).bottom];
  });
  expect(seen).toEqual(["56px", "56px", "56px", "57px", "56px"]);
});

// A failed plan puts its error text under the button, in the flow: it is not inside the pinned row and not pinned itself.
test("phone 393x760: a plan error is not pinned with the button", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 760 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.route("**/api/geocode*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q") ?? "";
    return r.fulfill({ json: [{ name: q, admin1: "CA", country: "US", latitude: q === "Mammoth" ? 37.6 : 34.1, longitude: -118.2 }] }); // two places: one place twice asks for a stop
  });
  await page.route("**/api/trips/plan", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "planner unavailable" }) }));
  await page.goto("/trips/plan");
  for (const [heading, q] of [["From", "Pasadena"], ["To", "Mammoth"]]) {
    await page.locator(`[data-plan-field][data-heading='${heading}']`).getByPlaceholder(new RegExp(heading)).fill(q);
    await page.getByRole("button", { name: new RegExp(q) }).first().click();
  }
  await page.getByRole("button", { name: "Plan trip" }).click();
  const err = page.locator("[data-plan-submit-error]");
  await expect(err).toBeVisible();
  await expect(page.locator("[data-plan-submit] [data-plan-submit-error]")).toHaveCount(0);
  const pinned = await err.evaluate((el) => { for (let n: Element | null = el; n && n.tagName !== "BODY"; n = n.parentElement) if (getComputedStyle(n).position === "sticky") return true; return false; });
  expect(pinned).toBe(false);
});
