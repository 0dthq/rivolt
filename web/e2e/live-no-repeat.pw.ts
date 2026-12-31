import { expect, test } from "@playwright/test";
import { stubApi, type StubOptions } from "./stub";

// The Live page adds to the Now card: what Now shows is not said again, as a figure or a graph.
const warm = (m: number) => 21 + 14 * (1 - Math.exp(-m / 45));
const dc = { elapsedMin: 25, soc: (m: number) => 15 + 40 * (1 - Math.exp(-m / 20)), kw: (m: number) => 190 * Math.exp(-m / 22) + 40, pack: warm };

async function live(page: import("@playwright/test").Page, o: StubOptions) {
  await stubApi(page, { nowEndpoint: true, quietUnknown: true, designPreview: ["now_v2", "live_v2"], ...o });
  await page.goto("/live");
}

test("live while charging: the power curve, and nothing the Now card has", async ({ page }) => {
  await live(page, { scenario: "charging", chargeCase: dc, liveSamples: true });
  await expect(page.getByTestId("live-curves")).toBeVisible();
  for (const id of ["live-charge-graph", "live-session-card", "live-battery", "live-charging-card"]) await expect(page.getByTestId(id)).toHaveCount(0);
  const main = page.locator("main");
  for (const said of ["Cost so far", "Range added", "Battery temperature", "Outside", "Cabin"]) await expect(main).not.toContainText(said);
});

test("live while asleep: the week's history, and no battery or range in the header", async ({ page }) => {
  await live(page, { scenario: "asleep", parkedCase: "asleep", drain: "ok" });
  await expect(page.getByTestId("live-loss")).toBeVisible();
  await expect(page.getByTestId("live-sleep")).toBeVisible();
  await expect(page.getByTestId("live-sleep")).not.toContainText("Invalid Date");
  await expect(page.getByTestId("live-last")).toBeVisible();
  await expect(page.getByTestId("live-battery")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("Outside");
});
