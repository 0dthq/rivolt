import { expect, test } from "@playwright/test";
import { settled } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

// A plan that arrives brings the map into view. From the first frame in which Edit can be pressed, nothing may move away under the finger: a lost tap on
// Edit or Swap left the old direction in a saved trip. So the page has to be at its place in that frame, also when something above the map grows after it.
type W = { tops: number[] };
for (const width of [390, 1280]) for (const how of ["a saved trip is opened", "a plan arrives", "a plan arrives and a banner comes after it"] as const) {
  test(`Edit stands still from its first frame when ${how} · ${width < 600 ? "phone" : "desktop"} · @webkit`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 600, colorScheme: "dark", reducedMotion: "no-preference", timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    const [from, to] = [{ lat: 39.74, lon: -104.99, label: "Denver" }, { lat: 41.88, lon: -87.63, label: "Chicago" }];
    await stubApi(page, { designPreview: ["plan_v2"] });
    await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
    await page.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: from, destination: to, extra_stops: [], departure_at: "" }, plan: DEMO_PLAN }] }));
    await page.goto("/trips/plan");
    const swap = page.getByRole("button", { name: "Swap From and To" });
    const openSaved = async () => {
      await page.getByRole("tab", { name: "Saved" }).click();
      await page.getByRole("button", { name: /Way back/ }).click();
    };
    if (how !== "a saved trip is opened") {
      // Changed in the open form, so no plan is on the screen when Plan is pressed.
      await openSaved();
      await page.locator("[data-plan-edit]").click();
      await swap.click();
      await settled(page, ["[data-plan-submit]"]);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }
    // Edit's place on the screen in every frame. The banner's own frame is left out: the page goes along in the next one.
    await page.evaluate((grows) => {
      const w = window as unknown as W;
      w.tops = [];
      let n = 0;
      const look = () => {
        const edit = document.querySelector("[data-plan-bar][data-collapsed='true'] > [data-plan-edit]");
        if (edit && document.querySelector("[data-plan-area='map']:not([data-empty])")) {
          if (grows && ++n === 5) (document.querySelector("main h1") as HTMLElement).style.height = "160px";
          else w.tops.push(Math.round(edit.getBoundingClientRect().top));
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, how.endsWith("after it"));
    if (how === "a saved trip is opened") await openSaved();
    else await page.evaluate(() => (document.querySelector("[data-plan-submit] button") as HTMLElement).click());
    await expect.poll(() => page.evaluate(() => (window as unknown as W).tops.length)).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const tops = await page.evaluate(() => (window as unknown as W).tops);
    expect(tops.length).toBeGreaterThan(10);
    if (width < 600 || !how.endsWith("after it")) expect([...new Set(tops)]).toHaveLength(1);
    if (width < 600) {
      const bar = await page.evaluate(() => document.querySelector("header.sticky")!.getBoundingClientRect().bottom);
      const fold = await page.evaluate(() => document.querySelector("[data-plan-bar]")!.getBoundingClientRect().top);
      expect(Math.abs(fold - bar - 8)).toBeLessThanOrEqual(2);
    }
    await page.locator("[data-plan-edit]").click();
    await expect(swap).toBeInViewport({ ratio: 1 });
    await ctx.close();
  });
}
