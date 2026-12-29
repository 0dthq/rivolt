import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stubApi } from "./stub";
import { SERVICE_TRACKER } from "./service-tracker-fixture";

const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

type Answer = { status?: number; body: unknown };
async function open(page: Page, o: { prep?: boolean; tracker?: boolean; to?: string; answers?: Answer[] } = {}) {
  await stubApi(page);
  const asked: string[] = [];
  const answers = o.answers ?? [{ body: SERVICE_TRACKER }];
  await page.route("**/api/service/enabled", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ prep: o.prep ?? false, tracker: o.tracker ?? true }) }));
  await page.route("**/api/service-tracker/**", (r) => {
    asked.push(`${r.request().method()} ${new URL(r.request().url()).search}`);
    const a = answers[Math.min(asked.length, answers.length) - 1];
    return r.fulfill({ status: a.status ?? 200, contentType: "application/json", body: JSON.stringify(a.body) });
  });
  await page.goto(o.to ?? "/truck/service-visits");
  return asked;
}
const part = (page: Page, name: string) => page.locator(`[data-service-part="${name}"]`);

test("the Truck page links to it without asking Rivian; opening it asks once", async ({ page }) => {
  const asked = await open(page, { to: "/truck" });
  await expect(page.locator("[data-service-link]")).toHaveCount(0);
  const link = page.getByRole("link", { name: "See service visits" });
  await expect(link).toBeVisible();
  expect(asked).toEqual([]);
  await link.click();
  await expect(part(page, "visits")).toContainText("Example Service Center");
  expect(asked).toEqual(["GET "]);
});

test("off: no link, and the page asks for nothing", async ({ page }) => {
  const asked = await open(page, { prep: true, tracker: false, to: "/truck" });
  await expect(page.getByRole("link", { name: "Prepare a service report" })).toBeVisible();
  await expect(page.locator("[data-service-visits-link]")).toHaveCount(0);
  await page.goto("/truck/service-visits");
  await expect(page.getByText("This page isn't available on your account.")).toBeVisible();
  expect(asked).toEqual([]);
});

test("shows each part and has nothing to act with @webkit", async ({ page }) => {
  await open(page);
  await expect(part(page, "visits")).toContainText("Estimate total: $184.50");
  await expect(part(page, "requests")).toContainText("Charging stops early");
  await expect(part(page, "warranty")).toContainText("Comprehensive");
  await expect(part(page, "maintenance")).toContainText("Replace cabin air filter");
  await expect(part(page, "past")).toContainText("Completed Sep 6, 2026");
  await expect(page.locator("[data-service-since]")).toContainText("Recorded again: plug-ins that added nothing");
  await expect(page.locator("[data-service-page]").getByRole("button", { name: /book|cancel|reschedule|approve|message/i })).toHaveCount(0);
});

test("a part Rivian refuses says so and the rest stay", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, visits_state: "refused", visits: [], warranty_state: "failed", warranty: [], maintenance: [], since: null } }] });
  await expect(part(page, "visits")).toHaveText("Rivian didn't share this with your account.");
  await expect(part(page, "warranty")).toHaveText("No answer from Rivian for your warranty. Refresh to try again.");
  await expect(part(page, "maintenance")).toHaveText("Rivian lists nothing as due.");
  await expect(part(page, "requests")).toContainText("Charging stops early");
  await expect(page.locator("[data-service-since]")).toHaveCount(0);
});

test("empty lists name the account that was read, not no visits at all", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, account_email: "driver@example.com", visits: [], requests: [] } }] });
  await expect(part(page, "visits")).toHaveText("Rivian lists no open visits for driver@example.com. If you see one in the Rivian app, check that it's signed in with the same account.");
  await expect(part(page, "requests")).toHaveText("Rivian lists no open requests for driver@example.com.");
});

test("a driver account with no visits listed is told where the main account's visits are", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, account_email: "driver@example.com", account_role: "driver", visits: [], requests: [] } }] });
  await expect(part(page, "visits")).toHaveText(
    "Rivolt is connected with a driver account, as we recommend. Rivian lists visits only for the account that booked them, so look in the Rivian app for visits booked with the main account.",
  );
});

test("empty lists without an email say the connected account", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, visits: [], requests: [] } }] });
  await expect(part(page, "requests")).toHaveText("Rivian lists no open requests for the connected Rivian account.");
});

test("one empty list beside a filled one keeps the short words", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, visits: [] } }] });
  await expect(part(page, "visits")).toHaveText("Rivian lists no open visits.");
});

test("a part that didn't refresh keeps its content and says from when", async ({ page }) => {
  await open(page, { answers: [{ body: { ...SERVICE_TRACKER, kept: { visits: "2026-10-19T15:00:00Z" } } }] });
  await expect(part(page, "visits")).toContainText("Example Service Center");
  await expect(part(page, "visits")).toContainText("This didn't refresh. Shown as read Oct 19, 2026");
  await expect(part(page, "requests")).not.toContainText("didn't refresh");
});

test("Refresh asks once more, and a failure keeps what was shown", async ({ page }) => {
  const asked = await open(page, { answers: [{ body: SERVICE_TRACKER }, { status: 503, body: { error: "paused" } }] });
  await expect(part(page, "visits")).toContainText("Example Service Center");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByRole("alert")).toContainText("Reading from Rivian is paused right now.");
  await expect(part(page, "visits")).toContainText("Example Service Center");
  expect(asked).toEqual(["GET ", "GET ?refresh=1"]);
});

test("a read that fails is not retried by itself; Refresh recovers", async ({ page }) => {
  const asked = await open(page, { answers: [{ status: 409, body: { error: "sign_in" } }, { body: SERVICE_TRACKER }] });
  await expect(page.getByText("Your Rivian sign-in has ended. Sign in again in Settings.")).toBeVisible();
  expect(asked).toHaveLength(1);
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(part(page, "visits")).toContainText("Example Service Center");
  expect(asked).toHaveLength(2);
});

for (const theme of ["dark", "light"] as const) {
  for (const width of [393, 1440]) {
    test(`fits at ${width} px, ${theme} @webkit`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme: theme });
      await open(page);
      await expect(part(page, "past")).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: path.join(SHOTS, `service-tracker-${width}-${theme}.png`), fullPage: true });
    });
  }
}
