import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { VEHICLE_ID, stubApi } from "./stub";

// Signed in without a usable truck, Plan trip says what is missing and offers connecting and a sample trip. The answers are the server's own: an
// account that never had a truck gets a 400; one that was connected keeps its vehicle on file and gets the 503 of a truck that is reconnecting; one Rivian
// wants a new sign-in for gets a 401. A trip with a night answers 200 with no day planned and the same classes.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const j = (b: unknown, status = 200, headers = {}) => ({ status, headers, contentType: "application/json", body: JSON.stringify(b) });
const NO_VEHICLE = j({ error: "vehicle_id required (no vehicle linked to this user)" }, 400);
const NOT_ANSWERING = j({ error: "the vehicle's owner did not answer", class: "outage" }, 503, { "Retry-After": "1" });
const SIGN_IN_AGAIN = j({ error: "rivian: needs re-authentication", class: "user_action", reason: "session expired" }, 401);
const noDay = (error_class: string, why: string) => j({ days: [], total: { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 }, failed_day: 1, error: `day 1 could not be planned: ${why}`, error_class });
const NIGHT_NOT_ANSWERING = noDay("outage", "the vehicle's owner did not answer");
const NIGHT_SIGN_IN_AGAIN = noDay("user_action", "session expired");
const TRUCK = { rivian_vehicle_id: VEHICLE_ID, display_name: "Sample R1S", model: "R1S", pack_kwh: 135 };

const DRAFT = {
  origin: { label: "Pasadena", lat: 34.15, lon: -118.14 }, destination: { label: "Mammoth Lakes", lat: 37.65, lon: -118.97 }, extraStops: [], overnightFlags: [], overnightOpts: {},
  maxOvernightSoCPct: 80, overnightDepartureLocal: "08:00", overnightL2Kw: 7, targetSoc: "20", startingSoc: "70", driveMode: "EVERYDAY", hasAdapter: false, departureAt: "", routePrefs: {},
};

async function plan(page: Page, rivian: "ok" | "reauth" | "disconnected", onFile: boolean, answer: ReturnType<typeof j>, nightAnswer?: ReturnType<typeof j>, typed: object = {}) {
  // No position from the truck: its place would fill From first and ask for a zone before the draft is drawn (the wait below).
  await stubApi(page, { designPreview: ["plan_v2"], rivian, demo: true, noFix: true });
  await page.route("**/api/vehicles", (r) => r.fulfill(j(onFile ? [{ id: VEHICLE_ID, name: "Sample R1S", model: "R1S", pack_kwh: 135 }] : [])));
  await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: onFile ? [TRUCK] : [] })));
  await page.route("**/api/vehicles/discovery", (r) => r.fulfill(j({ state: "none" })));
  let asked = 0;
  await page.route("**/api/trips/plan", (r) => { asked++; return r.fulfill(answer); });
  await page.route("**/api/trips/plan-multiday", (r) => { asked++; return r.fulfill(nightAnswer!); });
  const draft = nightAnswer ? { ...DRAFT, extraStops: [{ label: "Lone Pine", lat: 36.6, lon: -118.06 }], overnightFlags: [true] } : { ...DRAFT, ...typed };
  // Both places are filled in from a kept draft: with a truck on file From starts as the truck's own place.
  await page.addInitScript((draft) => sessionStorage.setItem("rivolt.plannerDraft", JSON.stringify({ v: 1, at: Date.now(), draft })), draft);
  // The button is enabled as soon as the draft is drawn, a moment before the planner's effects run: pressed in that moment, the request is built from
  // the empty form and the page says the planner isn't answering. The same effects ask for the draft's zones, so wait for that question.
  const settled = page.waitForRequest("**/api/trips/zones");
  await page.goto("/trips/plan");
  await settled;
  await page.getByRole("button", { name: /^Plan (2-day )?trip$/ }).click();
  return () => asked;
}

for (const width of [393, 1280]) {
  test.describe(width < 500 ? "phone 393 px" : "desktop 1280 px", () => {
    test.use({ viewport: { width, height: 852 } });
    for (const c of [
      { reason: "unlinked", rivian: "disconnected", onFile: false, answer: NO_VEHICLE, says: "Connect your Rivian, or try a sample trip.", connect: "Connect your Rivian" },
      { reason: "disconnected", rivian: "disconnected", onFile: true, answer: NOT_ANSWERING, says: "Your Rivian is no longer connected. Reconnect it, or try a sample trip.", connect: "Reconnect it" },
      { reason: "reauth", rivian: "reauth", onFile: true, answer: SIGN_IN_AGAIN, says: "Rivian wants you to sign in again. Reconnect your Rivian, or try a sample trip.", connect: "Reconnect your Rivian" },
      { reason: "no_truck", rivian: "ok", onFile: false, answer: NO_VEHICLE, says: "Your Rivian account is connected, but Rivolt has no truck from it yet. Check it in Settings, or try a sample trip.", connect: "Check it in Settings" },
    ] as const) {
      test(`${c.reason}: says what is missing, asks once, and both links work`, async ({ page }) => {
        const asked = await plan(page, c.rivian, c.onFile, c.answer);
        const box = page.locator(`[data-no-truck='${c.reason}']`);
        await expect(box).toContainText(c.says);
        // All of it can be read and pressed: on a phone the tab bar covers the bottom of the screen.
        const floor = async () => width < 500 ? (await page.locator("nav").last().boundingBox())!.y : 852;
        await expect.poll(async () => { const b = (await box.boundingBox())!; return b.y > 0 && b.y + b.height <= (await floor()); }, { message: "the message ends above the tab bar" }).toBe(true);
        await expect(page.getByText(/Reconnecting to Rivian/)).toHaveCount(0);
        expect(asked()).toBe(1);
        await page.screenshot({ path: path.join(SHOTS, `plan-without-truck-${c.reason}-${width}.png`) });
        await box.getByRole("link", { name: c.connect }).click();
        await expect(page).toHaveURL(/\/settings\?tab=account#rivian/);
        // Settings is drawn, so the planner is gone; Back brings up a new one, with the typed trip still in it.
        await expect(page.locator("[data-plan-form]")).toHaveCount(0);
        await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
        // The planner keeps the trip in its cleanup, which runs a moment after Settings is drawn: gone Back before that, there is nothing to bring up.
        await page.waitForFunction(() => sessionStorage.getItem("rivolt.plannerKept") !== null);
        await page.goBack();
        await expect(page.locator("[data-plan-form]")).toBeVisible();
        await expect(page.getByRole("group", { name: "From" })).toContainText(/Home|Pasadena/); // the sample start is named Home
        await expect(page.getByRole("group", { name: "To" })).toContainText("Mammoth Lakes");
        await expect(page.getByRole("button", { name: "Plan trip" })).toBeEnabled();
        await page.getByRole("button", { name: "Plan trip" }).click();
        await box.getByRole("link", { name: "try a sample trip" }).click();
        await expect(page).toHaveURL(/\/demo\/trips\/plan$/);
      });
    }

    for (const c of [
      { reason: "disconnected", rivian: "disconnected", answer: NIGHT_NOT_ANSWERING, says: "Your Rivian is no longer connected." },
      { reason: "reauth", rivian: "reauth", answer: NIGHT_SIGN_IN_AGAIN, says: "Rivian wants you to sign in again." },
    ] as const) {
      test(`${c.reason}, a trip with a night: the same message instead of a trip of no days`, async ({ page }) => {
        const asked = await plan(page, c.rivian, true, NOT_ANSWERING, c.answer);
        await expect(page.locator(`[data-no-truck='${c.reason}']`)).toContainText(c.says);
        await expect(page.getByText(/0-day trip|could not be planned/)).toHaveCount(0);
        expect(asked()).toBe(1);
      });
    }

    test("the truck connected in Settings: the whole typed trip is back, and the demo does not take it", async ({ page }) => {
      await plan(page, "disconnected", false, NO_VEHICLE, undefined, { origin: { label: "Bakersfield", lat: 35.37, lon: -119.02 }, extraStops: [{ label: "Lone Pine", lat: 36.6, lon: -118.06 }], overnightFlags: [false], targetSoc: "35" });
      await page.locator("[data-no-truck]").getByRole("link", { name: "Connect your Rivian" }).click();
      await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
      const to = page.getByRole("group", { name: "To" });
      const go = (url: string) => page.evaluate((url) => { history.pushState({}, "", url); dispatchEvent(new PopStateEvent("popstate")); }, url);
      await go("/demo/trips/plan");
      await expect(page.getByRole("button", { name: /LA to Las Vegas/ })).toBeVisible(); // the demo offers its own trips
      expect(await page.evaluate(() => sessionStorage.getItem("rivolt.plannerKept"))).toContain("Mammoth Lakes");
      await page.route("**/api/vehicles", (r) => r.fulfill(j([{ id: VEHICLE_ID, name: "Sample R1S", model: "R1S", pack_kwh: 135 }])));
      await page.route("**/api/vehicles/owned", (r) => r.fulfill(j({ vehicles: [TRUCK] })));
      await go("/trips/plan");
      await expect(to).toContainText("Mammoth Lakes");
      await expect(page.getByRole("group", { name: "From" })).toContainText("Bakersfield");
      await expect(page.locator("[data-plan-form]")).toContainText("Lone Pine");
      await page.getByRole("button", { name: "More options" }).click();
      await expect(page.getByLabel(/Target arrival/)).toHaveValue("35");
    });

    test("a connected truck that is reconnecting keeps its own words and the second try", async ({ page }) => {
      const asked = await plan(page, "ok", true, NOT_ANSWERING);
      await expect(page.getByText("Reconnecting to Rivian.")).toBeVisible();
      await expect(page.locator("[data-no-truck]")).toHaveCount(0);
      expect(asked()).toBe(2);
    });
  });
}
