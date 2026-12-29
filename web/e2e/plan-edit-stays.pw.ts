import { expect, test, type Browser } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A plan that arrives brings the map into view, once. Anything a person touches from then on ends that, before the scroll begins or halfway: the page
// must not move under a finger (a lost tap on Swap left the old direction in a saved trip).
type W = { asked: number; act?: () => void };
async function open(browser: Browser, width: number, act?: { what: string; when: string }) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, hasTouch: width < 600, colorScheme: "dark", reducedMotion: "no-preference", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const [from, to] = [{ lat: 39.74, lon: -104.99, label: "Denver" }, { lat: 41.88, lon: -87.63, label: "Chicago" }];
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
  await page.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: from, destination: to, extra_stops: [], departure_at: "" }, plan: DEMO_PLAN }] }));
  // Counts the page's own scrolls to the map. With `act` the page does it by itself, at the frame in question: from outside it comes too late on a
  // busy machine.
  await page.addInitScript((act) => {
    const w = window as unknown as W;
    w.asked = 0;
    const own = window.scrollTo.bind(window);
    const doIt = () => {
      const at = document.body;
      if (act?.what === "Edit") (document.querySelector("[data-plan-edit]") as HTMLElement).click();
      if (act?.what === "a press") at.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      if (act?.what === "a key") at.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      if (act?.what === "the wheel") at.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 1 }));
      if (act?.what === "focus in the form") document.querySelector("[data-plan-edit]")!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      w.act?.();
    };
    window.scrollTo = ((o: ScrollToOptions) => {
      own(o);
      if (o.behavior !== "smooth") return;
      w.asked++;
      if (act?.when !== "during the scroll" || w.asked > 1) return;
      const at = window.scrollY;
      const moving = () => (Math.abs(window.scrollY - at) > 3 ? doIt() : requestAnimationFrame(moving));
      requestAnimationFrame(moving);
    }) as typeof window.scrollTo;
    if (act?.when === "before the scroll") new MutationObserver((_, mo) => {
      if (!document.querySelector("[data-plan-area='map']:not([data-empty])")) return;
      mo.disconnect();
      requestAnimationFrame(() => requestAnimationFrame(doIt));
    }).observe(document, { childList: true, subtree: true, attributes: true });
  }, act);
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  const openTrip = () => page.getByRole("button", { name: /Way back/ }).click();
  return { ctx, page, openTrip };
}
const asked = () => (window as unknown as W).asked;

for (const width of [390, 1280]) for (const when of ["before the scroll", "during the scroll"]) for (const what of ["Edit", "a press", "a key", "the wheel", "focus in the form"]) {
  test(`${what} ${when} to the map ends it for good · ${width < 600 ? "phone" : "desktop"} · @webkit`, async ({ browser }) => {
    const { ctx, page, openTrip } = await open(browser, width, { what, when });
    // Where the page is a few frames after that is where it stays.
    await page.evaluate(() => { const w = window as unknown as W & { at?: number }; w.act = () => { let n = 0; const f = () => { if (++n < 4) requestAnimationFrame(f); else w.at = window.scrollY; }; requestAnimationFrame(f); }; });
    await openTrip();
    await page.waitForFunction(() => (window as unknown as { at?: number }).at !== undefined);
    await page.waitForTimeout(1500); // past the second in which a plan may still scroll, and past the scroll itself
    const [at, now, n] = await page.evaluate(() => { const w = window as unknown as W & { at: number }; return [w.at, window.scrollY, w.asked]; });
    expect(Math.abs(now - at)).toBeLessThanOrEqual(1);
    expect(n).toBe(when === "during the scroll" ? 1 : 0);
    await ctx.close();
  });
}

test("a plan nobody touches still scrolls to the map, once · desktop · @webkit", async ({ browser }) => {
  const { ctx, page, openTrip } = await open(browser, 1280);
  await openTrip();
  await page.waitForTimeout(2000);
  const top = await page.evaluate(() => document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top);
  expect(await page.evaluate(asked)).toBeLessThanOrEqual(1);
  expect(top).toBeLessThan(900 * 0.7);
  await ctx.close();
});

// The whole way as a person goes it: Edit, then Swap, with real presses. The form changes direction and the button does not move while it is pressed.
for (const width of [390, 1280]) for (const after of ["opening a saved trip", "planning"] as const) for (const [pace, pause, press] of [["at once", 0, 0], ["at a person's speed", 300, 80], ["after a look at the plan", 800, 80]] as const) {
  test(`Edit, then Swap after ${after}, ${pace}: the trip is turned round · ${width < 600 ? "phone" : "desktop"} · @webkit`, async ({ browser }) => {
    const { ctx, page, openTrip } = await open(browser, width);
    await openTrip();
    const edit = page.locator("[data-plan-edit]"), swap = page.locator("[data-plan-swap]"), ends = page.locator("[data-plan-endpoints]");
    if (after === "planning") {
      await edit.click();
      await page.locator("[data-plan-submit] button[type=submit]").click();
      await expect(edit).toHaveAttribute("aria-expanded", "false");
    }
    await page.waitForTimeout(pause);
    await edit.click({ delay: press });
    const before = await page.evaluate(asked);
    await page.waitForTimeout(pause && 500);
    await page.evaluate(() => {
      const w = window as unknown as { tops: number[] };
      w.tops = [];
      for (const k of ["pointerdown", "pointerup"]) window.addEventListener(k, () => w.tops.push(document.querySelector("[data-plan-swap]")!.getBoundingClientRect().top), true);
    });
    await swap.click({ delay: press });
    await expect(ends).toHaveText(/^Chicago/);
    const [down, up] = await page.evaluate(() => (window as unknown as { tops: number[] }).tops);
    expect(Math.abs(up - down)).toBeLessThanOrEqual(1);
    await page.waitForTimeout(1200);
    expect(await page.evaluate(asked)).toBe(before); // no scroll of the page's own since Edit
    await expect(ends).toHaveText(/^Chicago/);
    await ctx.close();
  });
}
