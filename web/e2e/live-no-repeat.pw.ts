import { expect, test, type Page } from "@playwright/test";
import { stubApi, type StubOptions } from "./stub";

// The Live page adds to the Now card: no graph is on both, and what Now says is not said again.
const warm = (m: number) => 21 + 14 * (1 - Math.exp(-m / 45));
const dc = { elapsedMin: 25, soc: (m: number) => 15 + 40 * (1 - Math.exp(-m / 20)), kw: (m: number) => 190 * Math.exp(-m / 22) + 40, pack: warm };
const drive = { elapsedMin: 22, mph: () => 40, soc: (m: number) => 71 - m * 0.18 };

const MODES: Record<string, { o: StubOptions; live: string }> = {
  charging: { o: { scenario: "charging", chargeCase: dc, liveSamples: true }, live: "live-gauges" },
  driving: { o: { scenario: "driving", driveCase: drive, liveDestination: "trip" }, live: "live-gauges" },
  asleep: { o: { scenario: "asleep", parkedCase: "asleep", drain: "ok" }, live: "live-loss" },
};

// Every chart a page names, the gauges aside (a gauge is one figure, not a graph).
const graphs = (page: Page) =>
  page.locator('main [aria-label][role="img"]').evaluateAll((els) => els.filter((e) => !e.closest('[data-testid="live-gauges"], .ui-gauge')).map((e) => e.getAttribute("aria-label") ?? ""));
// What a graph is of: its name up to the first figure or comma.
const subject = (label: string) => label.split(/[,.0-9]/)[0].trim().toLowerCase();

for (const [mode, m] of Object.entries(MODES)) {
  test(`${mode}: no graph is on both Now and Live`, async ({ page }) => {
    await stubApi(page, { nowEndpoint: true, quietUnknown: true, designPreview: ["now_v2", "now_charge_graph", "now_drive_graph", "now_parked_graph", "live_v2", "live_destination"], ...m.o });
    await page.goto("/");
    await expect.poll(async () => (await graphs(page)).length).toBeGreaterThan(1);
    const now = (await graphs(page)).map(subject);
    await page.goto("/live");
    await expect(page.getByTestId(m.live)).toBeVisible();
    const live = (await graphs(page)).map(subject);
    expect(live.filter((l) => now.includes(l))).toEqual([]);
    for (const banned of ["battery percent over", "battery from", "battery while parked", "speed since", "miles per day", "battery level by day"]) expect(live.join("|")).not.toContain(banned);
  });
}

test("live while charging: nothing the Now card says", async ({ page }) => {
  await stubApi(page, { nowEndpoint: true, quietUnknown: true, designPreview: ["now_v2", "live_v2"], ...MODES.charging.o });
  await page.goto("/live");
  await expect(page.getByTestId("live-gauges")).toBeVisible();
  for (const id of ["live-session-card", "live-battery"]) await expect(page.getByTestId(id)).toHaveCount(0);
  for (const said of ["Cost so far", "Range added", "Outside", "Charge limit"]) await expect(page.locator("main")).not.toContainText(said);
});

test("live while asleep: the week's history, and how old the figures are", async ({ page }) => {
  await stubApi(page, { nowEndpoint: true, quietUnknown: true, designPreview: ["now_v2", "live_v2"], ...MODES.asleep.o });
  await page.goto("/live");
  await expect(page.getByTestId("live-sleep")).toBeVisible();
  await expect(page.getByTestId("live-sleep")).not.toContainText("Invalid Date");
  await expect(page.getByTestId("live-last")).toBeVisible();
  await expect(page.locator("main")).toContainText("while the truck sleeps");
  await expect(page.locator("main")).not.toContainText("Outside");
});
