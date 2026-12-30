import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "./axe";
import { stubApi } from "./stub";

// Settings: the Rivian charging receipts switch, both ways. Turning it off deletes the stored receipts, so it asks first.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

async function open(page: Page, start: { optIn: boolean; available: boolean }) {
  await stubApi(page, { nowEndpoint: true });
  const puts: boolean[] = [];
  let optIn = start.optIn;
  await page.route("**/api/settings/rivian-receipts", (r) => {
    if (r.request().method() === "PUT") {
      optIn = (r.request().postDataJSON() as { opt_in: boolean }).opt_in;
      puts.push(optIn);
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ opt_in: optIn, available: start.available }) });
  });
  await page.goto("/settings#receipts");
  return puts;
}

const clean = async (page: Page) => {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include("#receipts").analyze()).violations.filter((x) => x.impact === "serious" || x.impact === "critical")).toEqual([]);
};

for (const v of [
  { n: "iphone", vp: { width: 390, height: 844 } },
  { n: "desktop", vp: { width: 1440, height: 900 } },
] as const) {
  for (const scheme of ["dark", "light"] as const) {
    test(`Settings: receipts turn on, and off after a confirmation · ${v.n} ${scheme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: v.vp, colorScheme: scheme });
      const page = await ctx.newPage();
      const puts = await open(page, { optIn: false, available: true });
      const card = page.locator("#receipts");
      const sw = card.getByRole("switch");
      await expect(sw).toHaveAttribute("aria-checked", "false");
      await card.screenshot({ animations: "disabled", path: path.join(SHOTS, `receipts-off-${v.n}-${scheme}.png`) });
      await sw.click();
      await expect(sw).toHaveAttribute("aria-checked", "true");
      await sw.click();
      await expect(card.getByRole("alertdialog")).toBeVisible();
      await clean(page);
      await card.screenshot({ animations: "disabled", path: path.join(SHOTS, `receipts-confirm-${v.n}-${scheme}.png`) });
      expect(puts).toEqual([true]);
      await card.getByRole("button", { name: "Turn off and delete" }).click();
      await expect(sw).toHaveAttribute("aria-checked", "false");
      await expect(card.getByText("Off. The stored receipts are deleted.")).toBeVisible();
      await card.screenshot({ animations: "disabled", path: path.join(SHOTS, `receipts-deleted-${v.n}-${scheme}.png`) });
      expect(puts).toEqual([true, false]);
      await ctx.close();
    });
  }
}

test("Settings: an opted-in account can turn receipts off where they are not available · iphone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  const puts = await open(page, { optIn: true, available: false });
  const card = page.locator("#receipts");
  await expect(card.locator("[data-receipts-paused]")).toBeVisible();
  await card.screenshot({ animations: "disabled", path: path.join(SHOTS, "receipts-paused-iphone.png") });
  await card.getByRole("switch").click();
  await card.getByRole("button", { name: "Turn off and delete" }).click();
  await expect(card.getByRole("switch")).toBeDisabled();
  await expect.poll(() => puts).toEqual([false]); // the switch goes off at the press; the request follows
  await ctx.close();
});
