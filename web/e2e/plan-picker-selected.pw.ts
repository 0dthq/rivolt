import { expect, test, type Locator } from "@playwright/test";
import { stubApi } from "./stub";

// The departure pickers show which day, hour and minute is chosen (#2943): filled, readable, marked for screen readers, and in sight when
// the picker opens. The trip leaves in another month than today, at an hour below the fold and a minute between the 5-minute steps.
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const TRIP = {
  id: "st-a", name: "Old trip", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z",
  inputs: { origin: pt("Chicago", 41.88, -87.63), destination: pt("Denver", 39.74, -104.99), extra_stops: [], overnight_flags: [], departure_at: "2027-01-15T18:37" },
};

const fill = (b: Locator) => b.evaluate((el) => getComputedStyle(el).backgroundColor);
const contrast = (b: Locator) =>
  b.evaluate((el) => {
    const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const luminance = (colour: string) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = colour;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, bl] = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    };
    const s = getComputedStyle(el);
    const [hi, lo] = [luminance(s.color), luminance(s.backgroundColor)].sort((a, c) => c - a);
    return (hi + 0.05) / (lo + 0.05);
  });

for (const theme of ["dark", "light"] as const) {
  for (const key of [true, false]) {
    test(`the pickers show the chosen day, hour and minute · key ${key ? "on" : "off"} · iphone · ${theme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: theme });
      const page = await ctx.newPage();
      await page.addInitScript((t) => localStorage.setItem("rivolt.theme", t), theme);
      await stubApi(page, key ? { designPreview: ["plan_v2"] } : {});
      await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [TRIP] }));
      await page.goto("/trips/plan");
      await page.getByRole("tab", { name: "Saved" }).click();
      await page.getByRole("button", { name: /Old trip/ }).click();
      await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true"); // the trip opens it; a press would scroll back up to it

      const when = page.locator("[data-plan-when-inner]");
      const pressed = (scope: Locator) => scope.locator("button:not([data-plan-chip])[aria-pressed='true']");
      const looksChosen = async (b: Locator, other: Locator) => {
        await expect(b).toBeInViewport();
        await page.mouse.move(0, 0);
        expect(await fill(b)).not.toBe(await fill(other));
        expect(await contrast(b)).toBeGreaterThanOrEqual(4.5);
      };

      await when.getByRole("button", { name: /Jan 15, 2027/ }).click();
      await expect(when.getByText("January 2027")).toBeVisible();
      await expect(pressed(when)).toHaveText(["15"]);
      await looksChosen(pressed(when), when.getByRole("button", { name: "16", exact: true }));
      await when.getByRole("button", { name: "16", exact: true }).click();
      await when.getByRole("button", { name: /Jan 16, 2027/ }).click();
      await expect(pressed(when)).toHaveText(["16"]);
      await when.getByRole("button", { name: /Jan 16, 2027/ }).click();

      await when.getByRole("button", { name: /06:37/ }).click();
      const hour = when.getByRole("group", { name: "Hour" });
      const min = when.getByRole("group", { name: "Min" });
      await expect(pressed(hour)).toHaveText(["18"]);
      await expect(pressed(min)).toHaveText(["37"]);
      await looksChosen(pressed(hour), hour.getByRole("button", { name: "17", exact: true }));
      await looksChosen(pressed(min), min.getByRole("button", { name: "35", exact: true }));
      if (process.env.PICKER_SHOTS) await page.screenshot({ path: `${process.env.PICKER_SHOTS}/time-${key}-${theme}-${test.info().project.name}.png` });
      await hour.getByRole("button", { name: "17", exact: true }).click();
      await expect(pressed(hour)).toHaveText(["17"]);
      await when.getByRole("button", { name: /05:37/ }).click();
      await when.getByRole("button", { name: /Jan 16, 2027/ }).click();
      if (process.env.PICKER_SHOTS) await page.screenshot({ path: `${process.env.PICKER_SHOTS}/date-${key}-${theme}-${test.info().project.name}.png` });
      await ctx.close();
    });
  }
}
