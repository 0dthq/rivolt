import { expect, test } from "@playwright/test";
import { quiet, settled } from "./settle";
import { DEMO_PLAN, stubApi, VEHICLE_ID } from "./stub";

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
    // Edit's place on the screen in every frame. An observer made in the frame reports it as painted, after everything the page did in that frame.
    await page.evaluate((grows) => {
      const w = window as unknown as W;
      w.tops = [];
      let n = 0;
      const look = () => {
        if (grows && w.tops.length && ++n === 5) (document.querySelector("main h1") as HTMLElement).style.height = "160px";
        const edit = document.querySelector("[data-plan-bar][data-collapsed='true'] > [data-plan-edit]");
        if (edit && document.querySelector("[data-plan-area='map']:not([data-empty])")) new IntersectionObserver(([e], io) => { io.disconnect(); w.tops.push(Math.round(e.boundingClientRect.top)); }).observe(edit);
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    }, how.endsWith("after it"));
    if (how === "a saved trip is opened") await openSaved();
    else await page.evaluate(() => (document.querySelector("[data-plan-submit] button") as HTMLElement).click());
    await expect.poll(() => page.evaluate(() => (window as unknown as W).tops.length)).toBeGreaterThan(0);
    await quiet(page, { stillFor: 1500 });
    // And enough painted frames, however slow the machine: past the banner's frame too.
    await expect.poll(() => page.evaluate(() => (window as unknown as W).tops.length)).toBeGreaterThan(10);
    const tops = await page.evaluate(() => (window as unknown as W).tops);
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

// A slow connection: the plan is there and the truck's battery comes seconds later. The places are long enough that the charge needs a second line. What a
// person can press keeps its place from the frame it comes in (aside: the map's markers, the sheet, and the map's "i", which rides on the sheet).
for (const width of [390, 1280]) for (const how of ["a saved trip is opened", "a plan arrives"] as const) {
  test(`no button moves on a slow connection when ${how} · ${width < 600 ? "phone" : "desktop"} · @webkit`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 600, colorScheme: "dark", reducedMotion: "no-preference", timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    const [from, to] = [{ lat: 35.47, lon: -97.52, label: "Oklahoma City, Oklahoma, United States" }, { lat: 35.2, lon: -111.65, label: "Flagstaff, Arizona, United States" }];
    await stubApi(page, { designPreview: ["plan_v2"] });
    await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
    await page.route("**/api/trips/plan", (r) => r.fulfill({ json: DEMO_PLAN }));
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: from, destination: to, extra_stops: [], departure_at: "" }, plan: DEMO_PLAN }] }));
    await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ id: VEHICLE_ID, rivian_vehicle_id: VEHICLE_ID, vin: "", display_name: "Truck", model: "R1T", model_year: 2024, pack_kwh: 135 }] } }));
    let battery = () => {};
    const charged = new Promise<void>((done) => { battery = done; });
    await page.route("**/api/**", async (r) => {
      if (/\/api\/state\//.test(r.request().url())) await charged;
      else await new Promise((d) => setTimeout(d, 300));
      await r.fallback();
    });
    await page.goto("/trips/plan");
    await page.getByRole("tab", { name: "Saved" }).click();
    const open = page.getByRole("button", { name: /Way back/ });
    if (how === "a plan arrives") {
      await open.click();
      await page.locator("[data-plan-edit]").click();
      await page.getByRole("button", { name: "Swap From and To" }).click();
      await settled(page, ["[data-plan-submit]"]);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }
    type S = { seen: Map<Element, number>; moved: Record<string, number[]> };
    await page.evaluate(() => {
      const w = window as unknown as S;
      w.seen = new Map();
      w.moved = {};
      const look = () => {
        if (document.querySelector("[data-plan-area='map']:not([data-empty])") && document.querySelector("[data-plan-bar][data-collapsed='true']")) {
          const painted = new IntersectionObserver((all) => {
            painted.disconnect();
            for (const { target: b, boundingClientRect: q } of all) {
              if (!q.height) continue;
              const first = w.seen.get(b);
              if (first === undefined) w.seen.set(b, q.top);
              else if (Math.abs(q.top - first) > 1) (w.moved[(b.getAttribute("aria-label") || b.textContent || b.tagName).slice(0, 40)] ??= []).push(Math.round(q.top - first));
            }
          });
          for (const b of document.querySelectorAll("main button, main a, main input, main summary, [data-plan-edit] > span:last-child")) if (!b.closest(".maplibregl-marker, .maplibregl-ctrl-attrib, [data-plan-sheet]")) painted.observe(b);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    if (how === "a plan arrives") await page.evaluate(() => (document.querySelector("[data-plan-submit] button") as HTMLElement).click());
    else await open.click();
    const line = page.locator("[data-plan-edit]");
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await quiet(page, { held: /\/api\/state\//, stillFor: 1500 }); // the battery read is held until battery()
    // An opened trip names its plan's own charge at once. A new plan starts at the truck's charge, so the line keeps room for it.
    const own = how === "a saved trip is opened";
    if (own) await expect(line).toContainText(/· \d+% charge(?! now)/);
    await expect(page.locator("[data-plan-edit] .invisible")).toHaveCount(own ? 0 : 1);
    const read = page.waitForResponse((r) => /\/api\/state\//.test(r.url()));
    battery();
    await read;
    await expect(page.locator("[data-plan-edit] .invisible")).toHaveCount(0);
    await expect(line).toContainText(own ? /· \d+% charge(?! now)/ : "% charge now");
    await quiet(page, { stillFor: 500 });
    const { seen, moved } = await page.evaluate(() => { const w = window as unknown as S; return { seen: w.seen.size, moved: Object.fromEntries(Object.entries(w.moved).map(([k, v]) => [k, [...new Set(v)]])) }; });
    expect(seen).toBeGreaterThan(5);
    expect(moved).toEqual({});
    await ctx.close();
  });
}
