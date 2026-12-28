import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi } from "./stub";
import { SERVICE_PROBLEMS } from "./service-fixture";

const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

async function open(page: Page, o: { prep?: boolean; to?: string; body?: unknown } = {}) {
  await stubApi(page);
  const asked: string[] = [];
  const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/service/enabled", (r) => r.fulfill(json({ prep: o.prep ?? true })));
  await page.route("**/api/service-prep/**", (r) => {
    asked.push(r.request().url());
    return r.fulfill(json(o.body ?? SERVICE_PROBLEMS));
  });
  await page.goto(o.to ?? "/truck/service");
  return asked;
}
const text = (page: Page) => page.getByLabel("Description").inputValue();

test("the Truck page links to the report only where it is on", async ({ page }) => {
  await open(page, { to: "/truck" });
  await page.getByRole("link", { name: "Prepare a service report" }).click();
  await expect(page.getByRole("heading", { name: "Service report" })).toBeVisible();
});

test("off: no link on Truck, and the page asks for nothing", async ({ page }) => {
  const asked = await open(page, { prep: false, to: "/truck" });
  await expect(page.getByRole("heading", { name: "Truck", exact: true })).toBeVisible();
  await expect(page.locator("[data-service-link]")).toHaveCount(0);
  await page.goto("/truck/service");
  await expect(page.getByText("This page isn't available on your account.")).toBeVisible();
  expect(asked).toEqual([]);
});

test("one tap leaves a stop out of the report, and a reload keeps it out @webkit", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { name: "3 of 4 stops in the report" })).toBeVisible();
  await expect(page.locator("[data-service-hint]")).toContainText("2 different places, home included");
  expect(await text(page)).not.toMatch(/may be|hint/i);
  expect(await text(page)).toContain("Sampleville area");
  await page.locator('[data-service-stop="p-b"]').getByRole("switch").click();
  await expect(page.getByRole("heading", { name: "2 of 4 stops in the report" })).toBeVisible();
  expect(await text(page)).not.toContain("Sampleville area");
  await page.reload();
  await expect(page.getByRole("heading", { name: "2 of 4 stops in the report" })).toBeVisible();
});

test("copy", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  const short = await page.getByLabel("Short message").inputValue();
  await page.getByRole("button", { name: "Copy message" }).click();
  await expect(page.getByText("Message copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(short);
  expect(short).toContain("at different places, including home");
  await page.getByRole("button", { name: "Copy description" }).click();
  await expect(page.getByText("Description copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await text(page));
});

test("pictures @webkit", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("img", { name: /List of the charging problems|Charging power on/ })).toHaveCount(3);
  const files: Buffer[] = [];
  const names: string[] = [];
  page.on("download", async (d) => {
    names.push(d.suggestedFilename());
    files.push(fs.readFileSync(await d.path()));
    if (process.env.SERVICE_OUT) await d.saveAs(path.join(process.env.SERVICE_OUT, d.suggestedFilename()));
  });
  await page.getByRole("button", { name: "Save pictures" }).click();
  await expect(page.getByText("Saved 3 pictures.")).toBeVisible();
  await expect.poll(() => files.length).toBe(3);
  expect(names.sort()).toEqual(["charging-1-list.jpg", "charging-2-power.jpg", "charging-3-power.jpg"]);
  expect(files.filter((f) => f.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])))).toHaveLength(3);
});

test("nothing found", async ({ page }) => {
  await open(page, { body: { ...SERVICE_PROBLEMS, stops: [], power_checked: 18 } });
  await expect(page.getByText(/Rivolt found none in the charges recorded since /)).toBeVisible();
  await expect(page.getByText("Power drops could be checked in 18 of 21 fast charges.")).toBeVisible();
});

for (const theme of ["dark", "light"] as const) {
  for (const width of [393, 1440]) {
    test(`fits at ${width} px, ${theme} @webkit`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await open(page);
      await expect(page.getByRole("button", { name: "Save pictures" })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(SHOTS, `service-report-${width}-${theme}.png`), fullPage: true });
    });
  }
}
