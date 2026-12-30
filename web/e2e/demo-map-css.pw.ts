import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// While a stylesheet added by script is still on its way (the map's sheets are), WebKit reports content that first appears
// as 0x0 to a ResizeObserver. A callback that then reads a layout property makes WebKit lay it out after all, inside the same
// delivery, which ends in "ResizeObserver loop completed with undelivered notifications". Here a sheet of the test's own is
// added just before the Now card gets its data, so the whole card first appears under a pending sheet.
test("@webkit the Now card arriving under a pending stylesheet raises no resize error · iphone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page, { demo: true, signedIn: false });
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/held-sheet.css", async (route) => {
    await held;
    await route.fulfill({ contentType: "text/css", body: "" });
  });
  await page.route(/\/api\/state\//, async (route) => {
    await page.evaluate(() => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "/held-sheet.css";
      document.head.append(link);
    });
    await route.fallback();
  });
  // One of the page's other reads is held too: while the page is still settling, the card reads no size of its own as it arrives.
  await page.route(/\/api\/ledger\/monthly/, async (route) => {
    await held;
    await route.fallback();
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/demo", { waitUntil: "commit" });
  await expect(page.getByTestId("now-slot-map")).toBeAttached(); // only the card with data has it
  // Two frames: the observers' first delivery happens while the sheet is held.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  release();
  await quiet(page);
  expect(errors).toEqual([]);
});
