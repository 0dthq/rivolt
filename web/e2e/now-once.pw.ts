import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID, vehicleState, type StubOptions } from "./stub";

// Now says the state and the one figure that matters; the graphs and the figures are on Live, each once; nothing is lost between them.
const FLAGS = ["live_v2", "now_parked_graph"];
const FULL = {
  ...JSON.parse(fs.readFileSync(path.join(process.cwd(), "..", "ios", "RivoltTests", "Fixtures", "state_full.json"), "utf8")),
  locked: true, doors_closed: true, frunk_closed: true, liftgate_closed: true, tailgate_closed: true, tonneau_closed: true,
};
const drive = { elapsedMin: 22, mph: () => 45, soc: (m: number) => 71 - m * 0.18 };
const dc = { elapsedMin: 25, soc: (m: number) => 15 + m, kw: (m: number) => 190 - m * 3, pack: (m: number) => 21 + m * 0.2 };

async function stub(page: Page, o: StubOptions, state: Record<string, unknown> = {}, now?: Record<string, unknown>) {
  await stubApi(page, { nowEndpoint: true, designPreview: FLAGS, ...o });
  const c = o.chargeCase;
  const live = c ? { battery_level_pct: c.soc(c.elapsedMin), charger_power_kw: c.kw(c.elapsedMin), charge_target_pct: 80 } : o.driveCase ? { speed_kph: 45 * 1.609344 } : {};
  await page.route(`**/api/state/${VEHICLE_ID}`, (r) => r.fulfill({ json: { ...FULL, ...vehicleState(o.scenario ?? "parked"), distance_to_empty: 300, ...live, ...state } }));
  if (now) {
    await page.route(new RegExp(`/api/vehicles/${VEHICLE_ID}/now`), async (r) => {
      const at = new Date().toISOString();
      await r.fulfill({ json: { version: 1, at, location_fix_at: at, connection: "replay", state: "parked", state_since: at, soc_at_state_start: 64, tire_pressure_min_bar: 2.8, failed_sleeps_6h: 0, charge: null, ...now } });
    });
  }
}
const hero = (page: Page) => page.locator("[data-now-v2]");
const GRAPHS = ["now-drive-graph", "now-charge-graph", "now-charge-graph-collecting", "now-parked-graph", "now-slot", "now-charge-power", "now-temps", "now-way-line"];
async function nowIsBare(page: Page) {
  await expect(page.getByTestId("now-answer-big")).toBeVisible();
  await expect(page.getByTestId("now-live-link")).toBeVisible();
  for (const id of GRAPHS) await expect(page.getByTestId(id), id).toHaveCount(0);
  await expect(hero(page)).not.toContainText("when done");
  await expect(hero(page)).not.toContainText(/Cabin|Outside/);
}
// Every label is on the page, and on it once.
async function once(page: Page, labels: (string | RegExp)[]) {
  for (const l of labels) await expect(page.locator("main").getByText(l, { exact: true }), String(l)).toHaveCount(1);
}

for (const destination of ["none", "trip"] as const) {
  test(`driving, destination ${destination}: Now is the answer, Live has the graph and each figure once @webkit`, async ({ page }) => {
    await stub(page, { scenario: "driving", driveCase: drive, liveDestination: destination });
    await page.goto("/");
    await nowIsBare(page);
    await expect(page.getByTestId("now-answer")).toContainText(destination === "trip" ? "Test Depot" : "mi");
    await page.goto("/live");
    await expect(page.getByTestId("now-drive-graph")).toHaveCount(1);
    await once(page, ["Speed", "Distance", "Time", "Efficiency", "Energy used", "Average speed", "Cabin", "Outside"]);
    // The state, the battery and the range are on both pages; nothing else is.
    await expect(page.getByTestId("live-battery")).toHaveText(/\d+% · 186 mi/);
    await expect(page.locator("main").getByText(/to Test Depot|Arrive/)).toHaveCount(0);
    await expect(page.getByTestId("live-battery")).toContainText("186 mi");
    await expect(page.locator("main").getByText(/Sport/)).toHaveCount(1);
  });
}

test("charging: Now is the finish time and the ring, Live has the graph and each figure once @webkit", async ({ page }) => {
  await stub(page, { scenario: "charging", chargeCase: dc });
  await page.goto("/");
  await nowIsBare(page);
  await expect(page.getByTestId("now-answer")).toContainText("Reaches 80% at");
  await expect(page.getByTestId("now-answer")).toContainText(/left/);
  await expect(page.getByTestId("now-ring-range")).toHaveCount(0);
  await page.goto("/live");
  await expect(page.getByTestId("live-charge-graph")).toHaveCount(1);
  await once(page, ["Rate", "Range added", "Energy", "Elapsed", "Cabin", "Outside"]);
  await expect(page.locator("main").getByText("Remaining", { exact: true })).toHaveCount(0);
  const main = page.locator("main");
  await expect(main.getByText(/when done/)).toHaveCount(1);
  await expect(main.getByText(/Plugged in .+ at 15%/)).toHaveCount(1);
  await expect(main.getByText(/from [0-9]+ kW/)).toHaveCount(1);
  await expect(main.getByText(/battery from 70/)).toHaveCount(1);
  await expect(main.getByText(/to target/)).toHaveCount(0);
  await expect(main.getByText("Charging session")).toHaveCount(0);
  await expect(main.getByText(/115(\.0)?\s?kW/)).toHaveCount(1);
});

test("plugged in and waiting: Now is the ring and the range, Live has the parked graph @webkit", async ({ page }) => {
  await stub(page, { scenario: "parked", parkedCase: "overnight" }, { charger_state: "charging_ready", charger_status: "chrgr_sts_connected_no_chrg", charge_target_pct: 80 }, { state: "plugged" });
  await page.goto("/");
  await expect(page.getByTestId("now-pill")).toContainText("Plugged in");
  await nowIsBare(page);
  await page.goto("/live");
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(1);
  await expect(page.getByTestId("now-parked-graph")).toContainText("Battery while plugged in");
  await expect(page.getByTestId("now-parked-graph")).not.toContainText(/parked/i);
  await expect(page.locator("main").getByText("plugged in", { exact: true })).toHaveCount(1);
  await expect(page.locator("main").getByText("charging", { exact: true })).toHaveCount(0);
});

test("parked: the graph stays on Now only and names the parked time once @webkit", async ({ page }) => {
  await stub(page, { scenario: "parked", parkedCase: "overnight" });
  await page.goto("/");
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(1);
  await expect(page.getByTestId("now-parked-graph").getByText("Parked", { exact: true })).toHaveCount(1);
  await expect(page.getByTestId("now-parked-graph")).not.toContainText(/\d\.\d%(?! each)/);
  await page.goto("/live");
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
});

test("a problem is said once on Live @webkit", async ({ page }) => {
  await stub(page, { scenario: "parked" }, { twelve_volt_battery_health: "LOW", wiper_fluid_state: "low" });
  await page.goto("/live");
  await expect(page.getByTestId("live-problems")).toContainText("12V battery: low");
  await expect(page.locator("main").getByText(/12V battery/)).toHaveCount(1);
  await expect(page.locator("main").getByText(/Wiper fluid/)).toHaveCount(1);
});

test("asleep: the same word on both pages, and the cabin and weather on Now only @webkit", async ({ page }) => {
  await stub(page, { scenario: "asleep", parkedCase: "asleep" }, { power_state: "sleep" }, { state: "asleep", asleep_since: new Date().toISOString() });
  await page.goto("/");
  await expect(page.getByTestId("now-pill")).toContainText("Asleep");
  await page.goto("/live");
  await expect(page.locator("main").getByText("asleep", { exact: true })).toHaveCount(1);
  await expect(page.locator("main").getByText("parked", { exact: true })).toHaveCount(0);
  await expect(page.locator("main").getByText("Cabin", { exact: true })).toHaveCount(0);
});
