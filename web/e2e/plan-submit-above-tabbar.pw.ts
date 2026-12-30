import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { quiet } from "./settle";
import { stubApi } from "./stub";

// #2560: with no truck connected the Plan trip button is the last thing on a form taller than a short phone's screen (393x760 with Safari's bars). It stays
// pinned above the tab bar, never behind it.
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

// Tabbing through the form on a short phone: every field that takes focus ends up above the pinned button (not behind it or the tab bar), and the
// button sits on the form's own surface (a mid-scroll still is in the CI artifacts).
test("phone 393x659: tabbing through the form keeps the focused field above the pinned Plan trip button", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { designPreview: ["plan_v2"], rivian: "disconnected", parkedPlace: "unknown" });
  await page.route("**/api/vehicles", (r) => r.fulfill(j([])));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j([])));
  await page.goto("/trips/plan");
  await expect(page.locator("[data-plan-form]")).toBeVisible();
  const row = page.locator("[data-plan-submit]");
  await expect(row).toHaveCSS("position", "sticky");
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await quiet(page); // a form still filling in is shorter, and the row not yet stuck
  await page.evaluate(() => window.scrollTo(0, 70));
  const shots = process.env.PLAN_V2_SHOTS || path.join(process.cwd(), "e2e", "__screenshots__");
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "plan-submit-mid-scroll-393x659.png") });
  // Mid-scroll the row is solid from above the button to the tab bar: no gap under it, room above it for a slider thumb's glow, and what is at
  // each point of that band is the row itself.
  const band = await page.evaluate(() => {
    const r = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
    const btn = document.querySelector("[data-plan-submit] button")!.getBoundingClientRect();
    const tabs = Array.from(document.querySelectorAll("nav")).pop()!.getBoundingClientRect();
    const hits = [0.1, 0.5, 0.9].flatMap((fx) => [r.top + 1, (r.top + btn.top) / 2, btn.bottom + 2, tabs.top - 2].map((y) => !!document.elementFromPoint(r.left + r.width * fx, y)?.closest("[data-plan-submit]")));
    return { gapBelow: tabs.top - r.bottom, roomAbove: btn.top - r.top, hits };
  });
  expect(band.gapBelow).toBeLessThanOrEqual(1);
  expect(band.roomAbove).toBeGreaterThanOrEqual(14);
  expect(band.hits.every(Boolean), JSON.stringify(band)).toBe(true);
  await page.getByRole("button", { name: "Swap From and To" }).focus();
  let seen = 0;
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    // The browser scrolls a tabbed-to field into view after the key press, and WebKit under load can take a few frames to do it: read the position
    // again until it has settled (a field that stays under the button never settles and fails at the timeout).
    const read = () => page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      const form = document.querySelector("[data-plan-form]");
      if (!el || !form?.contains(el) || el.closest("[data-plan-submit]")) return null;
      const r = el.getBoundingClientRect();
      const row = document.querySelector("[data-plan-submit]")!.getBoundingClientRect();
      return { name: el.getAttribute("aria-label") ?? el.id ?? el.tagName, top: r.top, bottom: r.bottom, rowTop: row.top };
    });
    const at = await read();
    if (!at) { if (seen > 3) break; continue; }
    seen++;
    await expect
      .poll(async () => {
        const now = await read();
        return !now || (now.bottom <= now.rowTop + 0.5 && now.top >= 0);
      }, { message: `${at.name} stays above the button row (ends ${at.bottom}, row starts ${at.rowTop})` })
      .toBe(true);
  }
  expect(seen).toBeGreaterThan(3);
});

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
