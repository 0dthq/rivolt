import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// The drive receipt's optional map: off until it is switched on, and when the tile archive cannot be read the image
// still saves with the plain line; whatever the map asks for stays on the page's own origin. (The real basemap is looked at in the preview
// shots; the style audit and the camera are in src/map/shareBasemap.test.ts.)
const SEGMENTS = ["_p~iF~ps|U_ulLnnqC_mqNvxq`@"];

for (const [name, size] of [["phone", { width: 393, height: 852 }], ["desktop", { width: 1280, height: 900 }]] as const) {
  test(`the map is off until switched on, and an unreadable archive leaves the plain line (${name})`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: size, colorScheme: "dark", acceptDownloads: true });
    const page = await ctx.newPage();
    await stubApi(page);
    await page.route("**/api/maps/tiles/us.pmtiles", (r) => r.fulfill({ status: 404, body: "" }));
    await page.route("**/api/drives/drive-4/postcard", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 1, distance_mi: 34, start: { label: "Start area" }, end: { label: "Destination area" }, route: { segments: SEGMENTS } }) }));
    await page.goto("/drives/drive-4");
    await page.getByRole("button", { name: "Share drive" }).click();
    const dlg = page.getByTestId("trip-receipt-sheet");
    const box = dlg.getByRole("checkbox", { name: "Route map" });
    await expect(box).not.toBeChecked();
    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));
    await box.check();
    await expect(dlg).toContainText("The map couldn't be drawn, so the image shows the route as a line.");
    const download = page.waitForEvent("download");
    await dlg.getByRole("button", { name: "Save image" }).click();
    expect((await download).suggestedFilename()).toMatch(/^rivolt-drive-\d{4}-\d{2}-\d{2}\.png$/);
    await expect(dlg.getByText("Saved rivolt-drive-")).toContainText("Saved rivolt-drive-");
    // Every request is on the page's own origin (the drive page's own map may still read terrain and fonts; that the card's style has none is
    // audited in src/map/shareBasemap.test.ts).
    const origin = new URL(page.url()).origin;
    for (const u of requests) {
      expect(u.startsWith(origin + "/"), u).toBe(true);
    }
    await ctx.close();
  });
}
