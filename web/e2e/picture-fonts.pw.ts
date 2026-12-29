import { expect, test, type Page } from "@playwright/test";
import { allTime, stubApi } from "./stub";

// A canvas doesn't wait for a font: text drawn before it is loaded comes out in the system's. So with fonts that take their time, no text of
// a shared picture may be drawn before they are there, and without them the picture is still made.
type Seen = { texts: { text: string; font: string; loaded: boolean }[] };
async function watch(page: Page) {
  await page.addInitScript(() => {
    const seen = ((window as unknown as { seen: Seen }).seen = { texts: [] });
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...at) {
      if (text && this.font.includes("Geist")) seen.texts.push({ text, font: this.font, loaded: [...document.fonts].some((f) => f.status === "loaded" && this.font.includes(f.family.replace(/["']/g, ""))) });
      return draw.call(this, text, ...(at as [number, number]));
    };
  });
}
const texts = (page: Page) => page.evaluate(() => (window as unknown as { seen: Seen }).seen.texts);

async function shareMonth(page: Page) {
  await allTime(page);
  await stubApi(page, { signedIn: false, demo: true, nowEndpoint: true });
  await page.goto("/demo/money");
  await page.getByRole("button", { name: "Share statement" }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("dialog").getByRole("button", { name: "Save image" }).click()]);
  expect(file.suggestedFilename()).toMatch(/\.png$/);
}

test("no text of a shared picture is drawn before our fonts are loaded @webkit", async ({ page }) => {
  await watch(page);
  await page.route(/\.woff2/, async (r) => {
    await new Promise((res) => setTimeout(res, 2000));
    await r.continue();
  });
  await shareMonth(page);
  const drawn = await texts(page);
  expect(drawn.length).toBeGreaterThan(3);
  expect(drawn.filter((t) => !t.loaded)).toEqual([]);
});

test("without our fonts the picture is still made @webkit", async ({ page }) => {
  await watch(page);
  await page.route(/\.woff2/, (r) => r.abort());
  await shareMonth(page);
  expect((await texts(page)).length).toBeGreaterThan(3);
});
