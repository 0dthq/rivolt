import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// The one-tap places under the planner's search boxes: Home is always a destination, and each saved place is listed once.
const j = (b: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(b) });
const HOME = { set: true, latitude: 44.37, longitude: -100.35, label: "Home" };
const SAVED = [
  { id: "a", label: "CB", latitude: 44.08, longitude: -103.23 },
  { id: "b", label: "CB", latitude: 44.09, longitude: -103.23 },
];

async function planner(page: Page, home: object = HOME) {
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/settings/home-location", (r) => r.fulfill(j(home)));
  await page.route("**/api/settings/planner/favorites", (r) => r.fulfill(j(SAVED)));
  await page.route("**/api/geocode**", (r) => r.fulfill(j([{ name: "Rapid City", latitude: 44.08, longitude: -103.23, admin1: "South Dakota", country: "United States" }])));
  await page.goto("/trips/plan");
}
const field = (page: Page, name: "From" | "To") => page.locator(`[data-plan-field][data-heading="${name}"]`);
const chips = (page: Page, name: "From" | "To") => field(page, name).locator("[data-plan-chip]");

for (const [at, width] of [["phone", 393], ["desktop", 1280]] as const) {
  test(`@webkit from Home to Home with a stop between, and without one · ${at}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    const bodies: unknown[] = [];
    await planner(page);
    await page.route("**/api/trips/plan", (r) => {
      bodies.push(r.request().postDataJSON());
      return r.fulfill(j(DEMO_PLAN));
    });
    const from = field(page, "From");
    // The start is filled from the truck or left to pick; pick Home either way.
    if (await from.getByRole("button", { name: "Clear From" }).isVisible()) await from.getByRole("button", { name: "Clear From" }).click();
    await chips(page, "From").filter({ hasText: "Home" }).click();
    await expect(chips(page, "To").first()).toHaveText("Home");
    await expect(chips(page, "To")).toHaveText(["Home", "CB", "CB 2"]);

    // No stop between: both ends stay, and Plan says what is missing.
    await chips(page, "To").first().click();
    await expect(from).toContainText("Home");
    await expect(field(page, "To")).toContainText("Home");
    await page.getByRole("button", { name: "Plan trip" }).click();
    await expect(page.locator("[data-plan-needs-stop]")).toHaveText("From and To are the same place. Add a stop to plan a round trip.");
    expect(bodies).toHaveLength(0);
    // Typing "home" finds it too.
    await from.getByRole("button", { name: "Clear From" }).click();
    await from.locator("input").fill("home");
    await from.locator("[data-search-home]").click();
    // Home to Home picked from the From side says the same.
    await expect(page.locator("[data-plan-needs-stop]")).toHaveCount(0);
    await page.getByRole("button", { name: "Plan trip" }).click();
    await expect(page.locator("[data-plan-needs-stop]")).toBeVisible();
    expect(bodies).toHaveLength(0);
    await field(page, "To").getByRole("button", { name: "Clear To" }).click();

    // With a stop between it is a round trip: both ends stay.
    await page.getByRole("button", { name: /More options/ }).click();
    await page.getByRole("button", { name: "+ add via stop" }).click();
    await page.getByPlaceholder("Search city or place…").fill("Rapid");
    await page.getByRole("button", { name: /Rapid City/ }).click();
    await chips(page, "To").first().click();
    await expect(page.locator("[data-plan-needs-stop]")).toHaveCount(0);
    await page.getByRole("button", { name: "Plan trip" }).click();
    await expect.poll(() => bodies.length).toBe(1);
    const way = (bodies[0] as { waypoints: { latitude: number }[] }).waypoints.map((w) => w.latitude);
    expect(way).toEqual([HOME.latitude, 44.08, HOME.latitude]);
  });
}

test("with no home set, a link to set one stands where the chip would", async ({ page }) => {
  await planner(page, { set: false, latitude: 0, longitude: 0 });
  await expect(field(page, "To").getByRole("link", { name: "Set home" })).toBeVisible();
  await expect(chips(page, "To")).toHaveText(["CB", "CB 2"]);
});
