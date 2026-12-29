import { expect, test } from "@playwright/test";
import { settled } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

// A plan that arrives brings the map into view. Edit pressed before that scroll begins, or during it, wins: the page stays at the form, whose buttons
// must not move away under the finger (a lost tap on Swap left the old direction in a saved trip).
type W = { asked: number };
// On a desktop the map of an opened trip is already in view beside the folded form: the page does not scroll there, so there is no "during".
for (const [width, when] of [[390, "before the scroll"], [390, "during the scroll"], [1280, "before the scroll"]] as const) {
  test(`Edit ${when} to the map keeps the page at the form · ${width < 600 ? "phone" : "desktop"} · @webkit`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 600, colorScheme: "dark", reducedMotion: "no-preference", timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    const [from, to] = [{ lat: 39.74, lon: -104.99, label: "Denver" }, { lat: 41.88, lon: -87.63, label: "Chicago" }];
    await stubApi(page, { designPreview: ["plan_v2"] });
    await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: from, destination: to, extra_stops: [], departure_at: "" }, plan: DEMO_PLAN }] }));
    // Every frame tells the page it came 16 ms after the last one: on a busy runner two real frames can use up the 100 ms the page waits before its scroll.
    await page.addInitScript(() => {
      const own = window.requestAnimationFrame.bind(window);
      let frame = 0;
      const count = () => { frame++; own(count); };
      own(count);
      window.requestAnimationFrame = (cb) => own(() => cb(frame * 16));
    });
    // Edit is pressed by the page itself, at the frame in question: a press from outside comes too late on a busy machine.
    await page.addInitScript((when) => {
      const w = window as unknown as W;
      w.asked = 0;
      const own = window.scrollTo.bind(window);
      const edit = () => (document.querySelector("[data-plan-edit]") as HTMLElement).click();
      window.scrollTo = ((o: ScrollToOptions) => {
        own(o);
        if (o.behavior !== "smooth") return;
        w.asked++;
        if (when !== "during the scroll") return;
        const at = window.scrollY;
        const moving = () => (Math.abs(window.scrollY - at) > 3 ? edit() : requestAnimationFrame(moving));
        requestAnimationFrame(moving);
      }) as typeof window.scrollTo;
      if (when === "before the scroll") new MutationObserver((_, mo) => {
        if (!document.querySelector("[data-plan-area='map']:not([data-empty])")) return;
        mo.disconnect();
        requestAnimationFrame(() => requestAnimationFrame(edit));
      }).observe(document, { childList: true, subtree: true, attributes: true });
    }, when);
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /Way back/ }).click();
    const swap = page.getByRole("button", { name: "Swap From and To" });
    await expect(swap).toBeVisible();
    await settled(page, ["[data-plan-submit]"]);
    await page.waitForTimeout(1200); // past the second in which a plan may still scroll
    expect(await page.evaluate(() => (window as unknown as W).asked)).toBe(when === "during the scroll" ? 1 : 0);
    await expect(swap).toBeInViewport({ ratio: 1 });
    await ctx.close();
  });
}
