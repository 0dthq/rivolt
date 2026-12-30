import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi, VEHICLE_ID, vehicleState } from "./stub";
import { quiet } from "./settle";
import { DRAWN_MS, drawnMap } from "./drawn";

// A phone drops a background page's WebGL context. The drive's map must come back with it: new positions and a theme change in between must not
// take the page down. All figures are made up.
const FULL = JSON.parse(fs.readFileSync(path.join(process.cwd(), "..", "ios", "RivoltTests", "Fixtures", "state_full.json"), "utf8"));
const lose = (page: Page) => page.getByTestId("live-drive-map").locator("canvas").evaluate((c: HTMLCanvasElement) => {
  const ext = (c.getContext("webgl2") ?? c.getContext("webgl"))!.getExtension("WEBGL_lose_context")!;
  (window as unknown as { lost: unknown }).lost = ext;
  ext.loseContext();
});
const restore = (page: Page) => page.evaluate(() => (window as unknown as { lost: { restoreContext: () => void } }).lost.restoreContext());

for (const flip of [true, false]) test(`the drive's map loses its WebGL context, the truck moves${flip ? ", the theme flips" : ""}, the context returns · @webkit`, async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load/.test(m.text())) errors.push(m.text().slice(0, 600)); });
  await stubApi(page, { scenario: "driving", liveSamples: true, designPreview: ["live_v2", "live_destination"], liveDestination: "trip" });
  let step = 0;
  await page.route(`**/api/state/${VEHICLE_ID}`, (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ...FULL, ...vehicleState("driving"), latitude: 35 + step * 0.01, longitude: -100 }) }));
  const move = async () => { for (let i = 0; i < 3; i++) { step++; await page.clock.fastForward(5000); await quiet(page); } };
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/live");
  const map = page.getByTestId("live-drive-map");
  // The markers come with the map's first drawing, so wait for that; a truck that is missing from a drawn map still fails quickly.
  await expect(drawnMap(map)).toBeAttached({ timeout: DRAWN_MS });
  await expect(page.getByTitle("Truck")).toBeVisible();
  await move();
  await lose(page);
  await move();
  await expect(map).toBeVisible();
  if (flip) await page.emulateMedia({ colorScheme: "light" });
  await move();
  await restore(page);
  await move();
  await expect(map).toBeVisible();
  await expect(page.getByTitle("Truck")).toBeVisible();
  await expect(map.locator(`[data-flavor=${flip ? "light" : "dark"}]`)).toBeAttached();
  await quiet(page, { stillFor: 1500 });
  if (process.env.SHOTS_DIR) await map.screenshot({ path: `${process.env.SHOTS_DIR}/live-${flip ? "flipped" : "same"}.png` });
  expect(errors).toEqual([]);
});
