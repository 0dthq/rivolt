import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "./axe";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// Settings → Notifications: the plug-in reminder and milestones (per device, off by default), the
// reminder's level and time (account-wide), the weekly recap, and the browser time zone on every save.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

type Body = Record<string, unknown>;

async function open(page: Page, opts: { off?: number; putStatus?: number; home?: boolean; tireLow?: boolean; tireLowOff?: boolean; fresh?: boolean; peak?: boolean; trip?: boolean } = {}) {
  await page.addInitScript((fresh) => {
    // A device that is already subscribed: the panel reads its switches back from the server.
    const sub = { endpoint: "https://push.test/device-1", toJSON: () => ({ endpoint: "https://push.test/device-1", keys: { p256dh: "a", auth: "b" } }), unsubscribe: async () => true };
    const reg = { pushManager: { getSubscription: async () => (fresh ? null : sub), subscribe: async () => sub } };
    Object.defineProperty(navigator.serviceWorker, "ready", { get: () => Promise.resolve(reg) });
    Object.defineProperty(Notification, "permission", { get: () => "granted" });
  }, opts.fresh ?? false);
  await stubApi(page);
  const subscribes: Body[] = [];
  const puts: Body[] = [];
  let eng = { timezone: "", timezone_stored: false, weekly_recap: false, plug_threshold_pct: 40, plug_remind_at: "20:00" };
  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/api/push/status", (r) => r.fulfill(json({ enabled: true, subscription_count: 1, tire_low_live: !opts.tireLowOff })));
  await page.route("**/api/push/vapid-key", (r) => r.fulfill(json({ public_key: "BAAA" })));
  await page.route("**/api/push/device", (r) =>
    r.fulfill(json({ preferences: { on_charging_done: true, on_plug_in_reminder: false, on_anomaly: true, on_software_update: true, on_milestones: false, on_tire_low: opts.tireLow, ...(opts.peak ? { on_peak_rate: true } : {}), ...(opts.trip ? { on_trip_tomorrow: true } : {}) } })),
  );
  await page.route("**/api/push/subscribe", (r) => {
    const b = r.request().postDataJSON() as { preferences: Body };
    subscribes.push(b.preferences);
    return r.fulfill(json({ ok: true, preferences: b.preferences }));
  });
  const optins: Body[] = [];
  await page.route("**/api/push/optin", (r) => {
    optins.push(r.request().postDataJSON() as Body);
    return r.fulfill(json({ ok: true }));
  });
  const offs: Body[] = [];
  await page.route("**/api/push/off", (r) => {
    offs.push(r.request().postDataJSON() as Body);
    return opts.off === 200 ? r.fulfill(json({ ok: true, devices_changed: 2 })) : r.fulfill(json({ error: "not found" }, 404));
  });
  await page.route("**/api/settings/home-location", (r) => r.fulfill(json({ set: !!opts.home, latitude: opts.home ? 30 : 0, longitude: opts.home ? -97 : 0, label: "Home" })));
  await page.route("**/api/settings/engagement", (r) => {
    if (r.request().method() === "GET") return r.fulfill(json(eng));
    if (opts.putStatus) return r.fulfill({ status: opts.putStatus, contentType: "text/plain", body: "timezone is not a zone" });
    const b = r.request().postDataJSON() as Body;
    puts.push(b);
    eng = { ...eng, ...(b as object), timezone_stored: true } as typeof eng;
    return r.fulfill(json(eng));
  });
  await page.goto("/settings?tab=notifications");
  if (opts.fresh) await expect(page.getByRole("button", { name: "Enable on this device" })).toBeVisible();
  else await expect(page.getByText("Subscribed on this device")).toBeVisible();
  return { subscribes, puts, offs, optins };
}

const plug = (page: Page) => page.getByRole("checkbox", { name: /Plug-in reminder/ });
const milestones = (page: Page) => page.getByRole("checkbox", { name: /Milestones/ });
const leftOpen = (page: Page) => page.getByRole("checkbox", { name: /Left open/ });
const tireLow = (page: Page) => page.getByRole("checkbox", { name: /Low tire pressure/ });

for (const v of [
  { n: "iphone", vp: { width: 390, height: 844 } },
  { n: "desktop", vp: { width: 1280, height: 900 } },
] as const) {
  test(`reminder and milestones start off, turn on with the zone, and set their level and time · ${v.n}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: v.vp, colorScheme: "dark", timezoneId: "America/Chicago" });
    const page = await ctx.newPage();
    const { subscribes, puts, optins } = await open(page);
    // Opt-in: off, as the server has them, until the user turns them on.
    await expect(plug(page)).not.toBeChecked();
    await expect(milestones(page)).not.toBeChecked();
    await expect(page.locator("[data-plug-reminder]")).toHaveCount(0);

    await plug(page).check();
    await expect(page.locator("[data-plug-reminder]")).toBeVisible();
    // The reminder goes through its own opt-in call, and the browser's zone is stored so it can ever fire.
    await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_plug_in_reminder: true });
    await expect.poll(() => puts.at(-1)).toEqual({ timezone: "America/Chicago" });
    // A re-save of the other switches sends all five and cannot turn the reminder on by itself.
    await page.getByRole("checkbox", { name: /What a charge cost/ }).uncheck();
    await expect.poll(() => subscribes.at(-1)).toMatchObject({ on_charging_done: false });
    expect(Object.keys(subscribes.at(-1)!).sort()).toEqual(["on_anomaly", "on_charging_done", "on_milestones", "on_plug_in_reminder", "on_software_update"]);
    // No home place saved: say where the reminder fires.
    await expect(page.locator("[data-plug-reminder]")).toContainText("Set your home place in Settings → Vehicle first");

    // Level and time are account-wide and carry the zone too.
    const level = page.getByLabel("Remind me below");
    await level.fill("30");
    await level.blur();
    await expect.poll(() => puts.at(-1)).toEqual({ plug_threshold_pct: 30, timezone: "America/Chicago" });
    const at = page.getByLabel("At", { exact: true });
    await at.fill("21:30");
    await at.blur();
    await expect.poll(() => puts.at(-1)).toEqual({ plug_remind_at: "21:30", timezone: "America/Chicago" });
    // A time the server would refuse is held back with a plain sentence.
    const n = puts.length;
    await at.fill("23:00");
    await at.blur();
    await expect(page.getByRole("alert")).toContainText("no later than 10:00 PM");
    expect(puts.length).toBe(n);
    await level.fill("99");
    await level.blur();
    await expect(page.getByRole("alert")).toContainText("5% to 95%");
    expect(puts.length).toBe(n);

    await milestones(page).check();
    await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_milestones: true });

    await page.getByRole("switch", { name: "Weekly recap by email" }).click();
    await expect.poll(() => puts.at(-1)).toEqual({ weekly_recap: true, timezone: "America/Chicago" });
    await expect(page.getByText(/Skipped on weeks with no driving\. Turn off any time\./)).toBeVisible();
    await expect(page.getByText(/haven.t visited/)).toHaveCount(0);
    await quiet(page);
    await page.screenshot({ path: path.join(SHOTS, `alerts-${v.n}-dark.png`), fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const res = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    const summary = res.violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((t) => t.target.join(" ")).join(" | ")}`);
    expect(summary, summary.join("\n")).toEqual([]);
    await ctx.close();
  });
}

test("with a home place there is no home note; Stop these reminders turns it off on every device when the server can", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { offs } = await open(page, { off: 200, home: true });
  await plug(page).check();
  await expect(page.locator("[data-plug-reminder]")).toBeVisible();
  await expect(page.locator("[data-plug-reminder]")).not.toContainText("Set your home place");
  await page.getByRole("button", { name: "Stop these reminders" }).click();
  await expect(page.getByText("Turned off on all your devices.")).toBeVisible();
  expect(offs).toEqual([{ kind: "plug_in_reminder" }]);
  await expect(plug(page)).not.toBeChecked();
  await ctx.close();
});

test("until the server can stop reminders everywhere, the button says it only stopped this device", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { optins } = await open(page, { home: true });
  await plug(page).check();
  await page.getByRole("button", { name: "Stop these reminders" }).click();
  await expect(page.getByText("Turned off on this device. Other devices keep it until you turn it off there.")).toBeVisible();
  await expect(plug(page)).not.toBeChecked();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_plug_in_reminder: false });
  await ctx.close();
});

test("if the zone cannot be saved, the reminder is not left on and the reason shows", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { optins } = await open(page, { putStatus: 400 });
  await plug(page).check();
  await expect(page.getByText(/Couldn't save your time zone, so this reminder was left off/)).toBeVisible();
  await expect(plug(page)).not.toBeChecked();
  // The opt-in is taken back, so the server does not keep a reminder that can never fire.
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_plug_in_reminder: false });
  await ctx.close();
});

test("Left open is off until the user turns it on, goes through its own opt-in call, and says what it covers", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { offs, optins, puts, subscribes } = await open(page, { off: 200, home: true });
  await expect(leftOpen(page)).not.toBeChecked();
  // The help names what is covered and what is not, and never promises it will always tell you.
  await expect(page.getByText(/Not windows\. It can be missed if the truck is offline/)).toBeVisible();
  await leftOpen(page).check();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_left_open: true });
  // No time zone is saved for it (it is not scheduled), and the subscribe call never carries it.
  expect(puts).toEqual([]);
  for (const s of subscribes) expect(Object.keys(s)).not.toContain("on_left_open");
  await page.getByRole("button", { name: "Stop left-open notifications" }).click();
  await expect.poll(() => offs.at(-1)).toEqual({ kind: "left_open" });
  await expect(leftOpen(page)).not.toBeChecked();
  await ctx.close();
});

test("Charging at the peak rate shows where the server has it, is on until turned off, and needs no time zone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { optins, puts } = await open(page, { peak: true });
  const peak = page.getByRole("checkbox", { name: /Charging at the peak rate/ });
  await expect(peak).toBeChecked();
  await peak.uncheck();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_peak_rate: false });
  expect(puts).toEqual([]);
  await ctx.close();
});

test("the trip-tomorrow line is on as the server has it, and switching it off saves no time zone · @webkit iphone", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { optins, puts } = await open(page, { peak: true, trip: true });
  const trip = page.getByRole("checkbox", { name: /Trip tomorrow: not enough charge/ });
  await expect(trip).toBeChecked();
  await quiet(page);
  await trip.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, "trip-tomorrow-iphone.png") });
  await trip.uncheck();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_trip_tomorrow: false });
  expect(puts).toEqual([]);
  await ctx.close();
});

test("a server without the peak-rate or trip-tomorrow alert shows no row for them", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, {});
  await expect(page.getByRole("checkbox", { name: /Left open/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Charging at the peak rate/ })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /Trip tomorrow/ })).toHaveCount(0);
  await ctx.close();
});

test("Low tire pressure is on as stored, goes through its own opt-in call both ways, and says where it stops", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "dark", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const { offs, optins, puts, subscribes } = await open(page, { off: 200, home: true, tireLow: true });
  await expect(tireLow(page)).toBeChecked();
  // The help says it repeats the truck, is no replacement for the truck's own warning, and can be missed.
  await expect(page.getByText(/doesn't replace the truck's own warning, which you should always follow, and it can be missed if the truck is offline or asleep/)).toBeVisible();
  await page.getByRole("button", { name: "Stop low-tire notifications" }).click();
  await expect.poll(() => offs.at(-1)).toEqual({ kind: "tire_low" });
  await expect(tireLow(page)).not.toBeChecked();
  await tireLow(page).check();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_tire_low: true });
  // No time zone is saved for it (it is not scheduled), and the subscribe call never carries it.
  expect(puts).toEqual([]);
  for (const s of subscribes) expect(Object.keys(s)).not.toContain("on_tire_low");
  await tireLow(page).uncheck();
  await expect.poll(() => optins.at(-1)).toEqual({ endpoint: "https://push.test/device-1", on_tire_low: false });
  await ctx.close();
});

// Someone who only uses the iPhone app: this browser is not subscribed, and the stops still show and reach every device.
for (const w of [390, 1440] as const) {
  for (const theme of ["dark", "light"] as const) {
    test(`stops for another device's switches, browser not subscribed · ${w}px · ${theme} @webkit`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme });
      const page = await ctx.newPage();
      await stubApi(page);
      const on: Record<string, boolean> = { plug_in_reminder: true, milestones: true, left_open: true };
      await page.route("**/api/push/status", (r) => r.fulfill({ json: { enabled: true, subscription_count: 0, on } }));
      const offs: string[] = [];
      await page.route("**/api/push/off", (r) => {
        const { kind } = r.request().postDataJSON() as { kind: string };
        offs.push(kind);
        on[kind] = false;
        return r.fulfill({ json: { ok: true, devices_changed: 1 } });
      });
      await page.goto("/settings?tab=notifications");
      const card = page.locator("#notifications");
      const stop = card.getByRole("button", { name: "Stop left-open notifications" });
      await expect(card.getByRole("button", { name: /^Stop / })).toHaveCount(3);
      await card.screenshot({ animations: "disabled", path: path.join(SHOTS, `notification-stops-${w}-${theme}.png`) });
      await stop.click();
      await expect(card.getByText("Turned off on all your devices.")).toBeVisible();
      await expect(stop).toHaveCount(0);
      await expect(card.getByRole("button", { name: /^Stop / })).toHaveCount(2);
      expect(offs).toEqual(["left_open"]);
      await ctx.close();
    });
  }
}

test("Low tire pressure is not offered while the server does not send it", async ({ page }) => {
  await open(page, { tireLowOff: true });
  await expect(plug(page)).toBeVisible();
  await expect(tireLow(page)).toHaveCount(0);
});

test("Enable on this device asks for neither software updates nor anomalies", async ({ page }) => {
  const { subscribes } = await open(page, { fresh: true });
  await expect(page.getByRole("checkbox", { name: /Left open/ })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Software updates|anomaly/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Enable on this device" }).click();
  await expect.poll(() => subscribes.length).toBe(1);
  expect(subscribes[0]).toMatchObject({ on_charging_done: true, on_anomaly: false, on_software_update: false });
});
