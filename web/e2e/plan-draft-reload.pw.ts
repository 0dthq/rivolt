import { expect, test, type ConsoleMessage, type Page, type Route } from "@playwright/test";
import { quiet } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

// A tab that asset-guard reloads (a JS chunk went missing in a deploy) keeps what was typed in the planner: the form is saved on
// "rivolt:before-reload" and taken back on the next load. Nothing was planned before, so the last-trip memory cannot be what restores it.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const INPUTS = { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [] };
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });

test("the planner form survives an asset-guard reload", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page);
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-a", name: "Old trip", inputs: INPUTS, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  await page.getByRole("button", { name: /More options/ }).click();
  await page.getByLabel("Target arrival SoC %").fill("33");

  // A lazy chunk fails to load: asset-guard reloads the tab after 1.5 s.
  await Promise.all([page.waitForEvent("load"), page.evaluate(() => window.dispatchEvent(new Event("vite:preloadError", { cancelable: true })))]);
  await page.getByRole("button", { name: /More options/ }).click();
  await expect(page.getByLabel("Target arrival SoC %")).toHaveValue("33");
  await expect(page.getByText("Chicago").first()).toBeVisible();
  await expect(page.getByText("Denver").first()).toBeVisible();
  // Taken back once: a second reload starts from the usual defaults.
  expect(await page.evaluate(() => window.sessionStorage.getItem("rivolt.plannerDraft"))).toBeNull();
  await ctx.close();
});

// The route map's chunk goes missing after Plan is pressed (a deploy under an open tab). The planner used to be unmounted by the failed
// import before asset-guard said "rivolt:before-reload", so the form and the plan were lost without a word.
async function askTwoDays(page: Page, fail: "once" | "always", opts: { forget?: boolean } = {}) {
  await stubApi(page);
  // asset-guard counts its reloads for two minutes: forgetting them on each load stands for failures further apart than that.
  if (opts.forget) await page.addInitScript(() => window.sessionStorage.removeItem("rivolt.assetReloads"));
  const asked = { plans: 0, loads: 0 };
  let failed = 0;
  await page.route("**/assets/TripRouteMap-*.js", (r) => (fail === "always" || failed++ === 0 ? r.abort() : r.fallback()));
  await page.route("**/api/geocode*", (r) => {
    const q = new URL(r.request().url()).searchParams.get("q") ?? "";
    return r.fulfill(j([{ name: q, admin1: "US", country: "", latitude: q.startsWith("Des") ? 41.59 : 41.26, longitude: -95 }]));
  });
  const day = (i: number) => ({ index: i, plan: DEMO_PLAN, depart_at: "2026-10-20T13:00:00Z", arrive_at: "2026-10-20T20:00:00Z", start: { latitude: 41, longitude: -87 }, end: { latitude: 41, longitude: -93 }, departure_soc: 90, arrival_soc: 24, destination_reached: true, soc_below_limit: false, costs: DEMO_PLAN.costs });
  await page.route("**/api/trips/plan-multiday", (r) => {
    asked.plans++;
    return r.fulfill(j({ days: [day(1), day(2)], total: { distance_meters: 900_000, drive_duration_sec: 30_000, charging_duration_sec: 3_000 } }));
  });
  await page.goto("/trips/plan");
  page.on("load", () => asked.loads++);
  const bar = page.locator("[data-plan-bar]");
  await bar.locator("[data-plan-field][data-heading='From']").getByRole("button", { name: /Home/ }).click();
  await bar.locator("[data-plan-field][data-heading='To']").getByPlaceholder(/To/).fill("Omaha");
  await page.getByRole("button", { name: /Omaha/ }).first().click();
  await bar.getByRole("button", { name: "Add an overnight" }).click();
  await bar.getByPlaceholder("Search city or place…").fill("Des Moines");
  await page.getByRole("button", { name: /Des Moines/ }).first().click();
  await page.getByRole("button", { name: "Plan 2-day trip" }).click();
  return asked;
}

async function formIsFilled(page: Page) {
  const bar = page.locator("[data-plan-bar]");
  await expect(bar.locator("[data-plan-field][data-heading='From']")).toContainText("Home");
  await expect(bar).toContainText("Omaha");
  await expect(bar).toContainText("Des Moines");
}

test("a route map that fails to load once: the plan comes back by itself after the reload · phone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const asked = await askTwoDays(page, "once");
  await expect.poll(() => asked.loads, { timeout: 10_000 }).toBe(1);
  await expect(page.locator("[data-day-card]")).toHaveCount(2);
  await formIsFilled(page);
  expect(asked.plans).toBe(2);
  await ctx.close();
});

test("a route map that keeps failing: two reloads, then the filled form and a message · phone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const asked = await askTwoDays(page, "always");
  await expect(page.getByText("so there is no plan yet")).toBeInViewport({ timeout: 15_000 });
  await formIsFilled(page);
  expect(asked).toEqual({ plans: 2, loads: 2 });
  await page.screenshot({ path: "e2e/__screenshots__/plan-after-two-reloads-phone.png" });
  // The reloads are used up: asked again, the plan shows without its map, and the page stays.
  await page.getByRole("button", { name: "Plan 2-day trip" }).click();
  await expect(page.locator("[data-day-card]")).toHaveCount(2);
  await expect(page.getByText("The map didn't load").first()).toBeVisible();
  await formIsFilled(page);
  expect(asked).toEqual({ plans: 3, loads: 2 });
  // Its button reloads with the trip kept, and the plan that was on screen is made again.
  await page.getByRole("button", { name: "Reload the page" }).first().click();
  await expect.poll(() => asked.loads, { timeout: 10_000 }).toBe(3);
  await expect(page.locator("[data-day-card]")).toHaveCount(2);
  await formIsFilled(page);
  expect(asked.plans).toBe(4);
  await ctx.close();
});

test("failures too far apart for asset-guard to count still plan again only once · phone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const asked = await askTwoDays(page, "always", { forget: true });
  await expect(page.getByText("so there is no plan yet")).toBeInViewport({ timeout: 15_000 });
  await formIsFilled(page);
  expect(asked).toEqual({ plans: 2, loads: 2 });
  await ctx.close();
});

// The old page stays usable until the server answers the reload, after asset-guard has had the form saved. A plan pressed in that
// wait, or still being made then, is cut off with the page, so the new page asks for it; with neither, nothing plans by itself.
async function openSaved(page: Page, days: 1 | 2) {
  await stubApi(page);
  const inputs = days === 2 ? { ...INPUTS, extra_stops: [pt("Des Moines", 41.59, -93.62)], overnight_flags: [true] } : INPUTS;
  await page.route("**/api/trips/saved", (r) => r.fulfill(j([{ id: "st-b", name: "My trip", inputs, created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z" }])));
  const day = (i: number) => ({ index: i, plan: DEMO_PLAN, depart_at: "2026-10-20T13:00:00Z", arrive_at: "2026-10-20T20:00:00Z", start: { latitude: 41, longitude: -87 }, end: { latitude: 41, longitude: -93 }, departure_soc: 90, arrival_soc: 24, destination_reached: true, soc_below_limit: false, costs: DEMO_PLAN.costs });
  const asked = { plans: 0, unanswered: false }; // unanswered: the next plan is still being made when its page goes
  const answer = (body: unknown) => (r: Route) => {
    asked.plans++;
    if (!asked.unanswered) return r.fulfill(j(body));
    asked.unanswered = false;
  };
  await page.route("**/api/trips/plan", answer(DEMO_PLAN));
  await page.route("**/api/trips/plan-multiday", answer({ days: [day(1), day(2)], total: { distance_meters: 900_000, drive_duration_sec: 30_000, charging_duration_sec: 3_000 } }));
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /My trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  const plan = page.getByRole("button", { name: days === 2 ? "Plan 2-day trip" : "Plan trip", exact: true });
  await expect(plan).toBeEnabled();
  return { asked, plan };
}

// asset-guard's reload with a slow server: its answer waits until the old page has pressed (or not). Playwright's own press would
// wait for the next page, so the old one presses itself. asked.plans then counts from the new page on.
async function slowReload(page: Page, asked: { plans: number }, press: string | null) {
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/trips/plan", async (r) => {
    if (r.request().resourceType() !== "document") return r.fallback();
    await held;
    asked.plans = 0; // the old page's request, where the engine still sends one, is not counted
    await r.fallback();
  });
  const done = (m: ConsoleMessage) => { if (m.text() === "old page done") answer(); };
  page.on("console", done);
  await page.evaluate((press) => {
    window.addEventListener("rivolt:before-reload", () => setTimeout(() => {
      if (press) [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === press)?.click();
      setTimeout(() => console.log("old page done"), 200);
    }), { once: true });
    window.dispatchEvent(new Event("vite:preloadError", { cancelable: true }));
  }, press);
  await page.waitForEvent("load");
  page.off("console", done);
  await page.unroute("**/trips/plan");
}

const EMPTY = "Your route and charging stops appear here.";

for (const days of [1, 2] as const) {
  for (const when of ["pressed while the reload waits", "still being made at the reload", "not asked for"] as const) {
    test(`${days}-day plan ${when}: ${when === "not asked for" ? "nothing plans by itself" : "the new page plans it once"} · phone`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
      const page = await ctx.newPage();
      const { asked, plan } = await openSaved(page, days);
      const name = (await plan.innerText()).trim();
      if (when === "still being made at the reload") {
        asked.unanswered = true;
        await plan.click();
        await expect.poll(() => asked.plans).toBe(1);
      }
      await slowReload(page, asked, when === "pressed while the reload waits" ? name : null);
      const wanted = when !== "not asked for";
      // With a plan on screen the phone folds the form away; without one the form is what shows that it came back.
      if (!wanted) await expect(page.locator("[data-plan-bar]")).toContainText("Denver");
      await expect(page.getByText(EMPTY)).toHaveCount(wanted ? 0 : 1);
      await expect.poll(() => asked.plans).toBe(wanted ? 1 : 0);
      await quiet(page);
      expect(asked.plans).toBe(wanted ? 1 : 0);
      await ctx.close();
    });
  }
}

// The second reload does not ask again by itself: it says so, also when the plan it cuts off is the one the page asked for itself.
test("a second reload while the page's own plan is still being made says so · phone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const { asked, plan } = await openSaved(page, 2);
  await plan.click();
  await expect(page.locator("[data-day-card]")).toHaveCount(2);
  // The first reload: the new page plans again by itself, and that request is left unanswered.
  asked.unanswered = true;
  await slowReload(page, asked, null);
  await expect.poll(() => asked.plans).toBe(1);
  await slowReload(page, asked, null);
  await expect(page.getByText("so there is no plan yet")).toBeVisible();
  await quiet(page);
  expect(asked.plans).toBe(0);
  await ctx.close();
});
