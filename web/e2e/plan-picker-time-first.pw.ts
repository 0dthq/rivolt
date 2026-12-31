import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// A time picked with no date (#2945) is for the next time the clock shows it, and the date shows at once. It is 10:42 on Tuesday
// November 17, 2026 in Los Angeles here, whatever instant the suite is pinned to.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const TRIP = {
  id: "st-a", name: "Old trip", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z",
  inputs: { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [], departure_at: "" },
};

async function open(page: Page) {
  const bodies: Record<string, unknown>[] = [];
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.clock.setFixedTime(new Date("2026-11-17T18:42:00Z"));
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [TRIP] }));
  await page.route("**/api/trips/plan", (r) => {
    bodies.push(r.request().postDataJSON() as Record<string, unknown>);
    return r.fulfill({ json: DEMO_PLAN });
  });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Old trip/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it
  const [date, time] = [page.locator("[data-plan-when-exact] > div").nth(0).getByRole("button").first(), page.locator("[data-plan-when-exact] > div").nth(1).getByRole("button").first()];
  const pick = (list: "Hour" | "Min", v: string) => page.getByRole("group", { name: list }).getByRole("button", { name: v, exact: true }).click();
  await expect(date).toHaveText("Select date");
  return { bodies, date, time, pick };
}

test.use({ viewport: { width: 393, height: 852 }, timezoneId: "America/Los_Angeles" });

test("a time picked with no date gets today, or tomorrow once it has passed · iphone", async ({ page }) => {
  const { bodies, date, time, pick } = await open(page);
  await time.click();
  // 10:00 has passed, so that is tomorrow; 10:45 has not, so the date comes back to today.
  await pick("Hour", "10");
  await expect(date).toHaveText("Nov 18, 2026");
  await pick("Min", "45");
  await expect(date).toHaveText("Nov 17, 2026");
  await expect(time).toHaveText("10:45 AM");
  await pick("Hour", "08");
  await expect(date).toHaveText("Nov 18, 2026");
  await time.click();
  await page.getByRole("button", { name: "Plan trip" }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].depart_at).toBe("2026-11-18T16:45:00.000Z");
});

test("a time picked after a chosen date keeps that date · iphone", async ({ page }) => {
  const { date, time, pick } = await open(page);
  // The time first, then the guessed day itself is confirmed: from then on it is the person's own date.
  await time.click();
  await pick("Hour", "09");
  await expect(date).toHaveText("Nov 18, 2026");
  await date.click();
  await page.getByRole("button", { name: "18", exact: true }).click();
  await time.click();
  await pick("Hour", "20");
  await expect(date).toHaveText("Nov 18, 2026");
  await expect(time).toHaveText("08:00 PM");
});

for (const viaNow of [false, true]) {
  test(`a preset that matches the guess is still a chosen date${viaNow ? ", after Now" : ""} · iphone`, async ({ page }) => {
    const { date, time, pick } = await open(page);
    await time.click();
    await pick("Hour", "08"); // the guess: tomorrow at 8:00, the same moment as the preset
    await expect(date).toHaveText("Nov 18, 2026");
    await time.click();
    if (viaNow) await page.getByRole("button", { name: "Now", exact: true }).click();
    await page.getByRole("button", { name: "Tomorrow 8am" }).click();
    await time.click();
    await pick("Hour", "20");
    await expect(date).toHaveText("Nov 18, 2026");
    await expect(time).toHaveText("08:00 PM");
  });
}

test("paging the calendar never marks another day · iphone", async ({ page }) => {
  const { date } = await open(page);
  await page.getByRole("button", { name: "Tomorrow 8am" }).click();
  await date.click();
  await expect(page.locator("[data-keep-grid] [aria-pressed='true']")).toHaveText("18");
  const filled = await page.getByRole("button", { name: "Next month" }).evaluate(async (next) => {
    const seen: string[] = [];
    (next as HTMLElement).click();
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      for (const b of document.querySelectorAll("[data-keep-grid] button[aria-pressed='false']")) {
        const bg = getComputedStyle(b).backgroundColor;
        if (!/^(transparent|rgba\(0, 0, 0, 0\))$/.test(bg)) seen.push(`${b.textContent} ${bg}`);
      }
    }
    return seen;
  });
  expect(filled).toEqual([]);
  await expect(page.getByText("December 2026")).toBeVisible();
});
