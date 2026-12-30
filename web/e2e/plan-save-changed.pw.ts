import { expect, test, type Browser, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// Save on a trip that was changed since it was planned: it is planned again first, so the new places never go with the old plan. When it cannot
// be planned nothing is saved. An unchanged trip is saved straight away.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const DENVER = pt("Denver", 39.74, -104.99);
const CHICAGO = pt("Chicago", 41.88, -87.63);
const OMAHA = pt("Omaha", 41.26, -95.94);
type Body = { name?: string; inputs: { origin: { label: string }; destination: { label: string } }; plan?: { made_for?: string; kind?: string; days?: unknown[] } };

const dayOf = (index: number) => ({ index, depart_at: `2026-11-1${7 + index}T15:00:00Z`, arrive_at: `2026-11-1${7 + index}T21:00:00Z`, start_soc: 80, arrival_soc: 40, drive_seconds: 21600, charge_seconds: 0, distance_meters: 480000, plan: DEMO_PLAN });

async function open(browser: Browser, { width = 393, night = false }: { width?: number; night?: boolean } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 852 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const seen = { fail: false, order: [] as string[], saves: [] as Body[] };
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
  const inputs = { origin: DENVER, destination: CHICAGO, extra_stops: night ? [OMAHA] : [], overnight_flags: night ? [true] : [], departure_at: "" };
  const saved = { id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs, plan: { ...DEMO_PLAN, made_for: "old" } };
  await page.route(/\/api\/trips\/saved(\/st-a)?$/, (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: [saved] });
    seen.order.push("save");
    seen.saves.push(r.request().postDataJSON() as Body);
    return r.fulfill({ json: { ...saved, ...(r.request().postDataJSON() as Body) } });
  });
  await page.route("**/api/trips/plan", (r) => {
    seen.order.push("plan");
    if (seen.fail) return r.fulfill({ status: 502, json: { error: "x", class: "transient" } });
    const w = (r.request().postDataJSON() as { waypoints: { longitude: number }[] }).waypoints[0];
    return r.fulfill({ json: { ...DEMO_PLAN, made_for: w.longitude === DENVER.lon ? "Denver" : "Chicago" } });
  });
  await page.route("**/api/trips/plan-multiday", (r) => {
    seen.order.push("plan");
    return r.fulfill({ json: { days: [dayOf(0), dayOf(1)], total: { drive_seconds: 43200, charge_seconds: 0, distance_meters: 960000 } } });
  });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Way back/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it
  await expect(page.locator("[data-save-trip]")).toBeVisible();
  return { page, seen };
}
// On a phone Save is at the end of the sheet: opened fully for it, and folded again to reach the form.
const sheet = async (page: Page, open: boolean) => {
  const el = page.locator("[data-plan-sheet]");
  if (page.viewportSize()!.width > 600 || (await el.count()) === 0) return;
  const there = open ? /^full$/ : /^(peek|min)$/;
  await expect(async () => {
    if (!there.test((await el.getAttribute("data-snap")) ?? "")) await page.locator("[data-plan-sheet-handle]").press(open ? "ArrowUp" : "ArrowDown");
    await expect(el).toHaveAttribute("data-snap", there, { timeout: 500 });
  }).toPass({ timeout: 15000 });
};
const swap = async (page: Page) => {
  await sheet(page, false);
  const button = page.getByRole("button", { name: /swap/i });
  await expect(async () => {
    if (await button.isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 });
    await expect(button).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  // The press can miss as well while the page scrolls: pressed again only when the form still has the old way.
  // Only the places count: the rest of the bar (the departure, the charge) changes by itself.
  const places = async () => (await page.locator("[data-plan-edit]").textContent())!.split("·")[0]!.trim();
  const was = await places();
  await expect(async () => {
    if ((await places()) === was) await button.click({ timeout: 1000 });
    await expect.poll(places, { timeout: 1000 }).not.toBe(was);
  }).toPass({ timeout: 15000 });
};
const update = async (page: Page) => {
  await sheet(page, true);
  await page.getByRole("button", { name: "Update saved trip" }).click();
  await page.locator("[data-save-trip]").getByRole("button", { name: "Update" }).click();
};
const plan = async (page: Page) => {
  await sheet(page, false);
  await page.getByRole("button", { name: /^(Plan (trip|\d+-day trip)|Update plan)$/ }).click();
};

for (const width of [393, 1280]) {
  test(`changed places are planned again, then saved with their own plan · ${width === 393 ? "iphone" : "desktop"}`, async ({ browser }) => {
    const { page, seen } = await open(browser, { width });
    await swap(page);
    await update(page);
    await expect(page.locator("[data-save-trip]")).toContainText("Saved as");
    expect(seen.order).toEqual(["plan", "save"]);
    expect(seen.saves[0]).toMatchObject({ inputs: { origin: { label: "Chicago" }, destination: { label: "Denver" } }, plan: { made_for: "Chicago" } });
    await update(page); // nothing changed since
    await expect.poll(() => seen.order).toEqual(["plan", "save", "save"]);
    await page.context().close();
  });
}

test("an unchanged trip is saved straight away, also after a swap back · iphone", async ({ browser }) => {
  const { page, seen } = await open(browser);
  await swap(page);
  await swap(page);
  await update(page);
  await expect(page.locator("[data-save-trip]")).toContainText("Saved as");
  expect(seen.order).toEqual(["save"]);
  expect(seen.saves[0]).toMatchObject({ inputs: { origin: { label: "Denver" } }, plan: { made_for: "old" } });
  await page.context().close();
});

test("a changed departure is planned again first · @webkit", async ({ browser }) => {
  const { page, seen } = await open(browser, { width: 1280 });
  if (await page.getByRole("button", { name: "Tomorrow 8am" }).isHidden()) await page.locator("[data-plan-edit]").click();
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan", "save"]);
  await page.context().close();
});

test("a trip with a night saves the new days · iphone", async ({ browser }) => {
  const { page, seen } = await open(browser, { night: true });
  await swap(page);
  await update(page);
  await expect.poll(() => seen.order).toEqual(["plan", "save"]);
  expect(seen.saves[0].plan).toMatchObject({ kind: "multiday" });
  expect(seen.saves[0].plan!.days).toHaveLength(2);
  await page.context().close();
});

test("when the change cannot be planned nothing is saved and the page says why · iphone", async ({ browser }) => {
  const { page, seen } = await open(browser);
  seen.fail = true;
  // The saved plan is still on screen: the reason is at the button.
  await swap(page);
  await update(page);
  await expect(page.locator("[data-save-trip]").getByRole("alert")).toHaveText(/^“Way back” wasn't saved: the trip couldn't be planned\. Rivian's planner isn't answering right now\./);
  expect(seen.saves).toHaveLength(0);
  // The same with a fresh plan: it stays as well, the reason is at the button, and a second try from Saved does not store the new places with it.
  seen.fail = false;
  await plan(page);
  await expect(page.locator("[data-plan-sheet]").getByRole("heading", { name: "Chicago → Denver" })).toBeVisible(); // the new plan is here: failing from now on is not for this one
  await expect(page.locator("[data-save-trip]").getByRole("alert")).toHaveCount(0);
  seen.fail = true;
  await swap(page);
  await update(page);
  await expect(page.locator("[data-save-trip]").getByRole("alert")).toHaveText(/^“Way back” wasn't saved: the trip couldn't be planned\. Rivian's planner isn't answering right now\./);
  await sheet(page, false); // the plan is still there, and its sheet, fully open, covers the tabs
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(page.getByText(/^“Way back” wasn't saved: the trip couldn't be planned/)).toBeVisible();
  expect(seen.saves).toHaveLength(0);
  await page.context().close();
});
