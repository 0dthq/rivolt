import { expect, test, type Page } from "@playwright/test";
import { stubApi } from "./stub";

// Settings has one way in (the account's circle with its initial, top right on every screen) and the same groups, in the same order and
// under the same names, as the iPhone app. Every setting is in the group where one looks for it, and every link that pointed at a card
// before the groups were sorted still opens the right group with the card in view.
const GROUPS = ["Account", "Security", "Vehicle", "Charging", "Trip planner", "Notifications", "App", "Data"];

// [the link as it is written somewhere in the app or in a mail, the group it must open, the card it must show]
const LINKS: [string, string, string][] = [
  ["/settings", "account", "you"],
  ["/settings?tab=account", "account", "you"],
  ["/settings#rivian", "account", "rivian"],
  ["/settings?tab=account#rivian", "account", "rivian"],
  ["/settings?tab=connections#rivian", "account", "rivian"],
  ["/settings#plan", "account", "plan"],
  ["/settings#profile", "vehicle", "profile"],
  ["/settings#lease", "vehicle", "lease"],
  ["/settings#home", "vehicle", "home"],
  ["/settings#display", "vehicle", "display"],
  ["/settings?tab=account#ambient-temp", "vehicle", "ambient-temp"],
  ["/settings?tab=charging#cost", "charging", "cost"],
  ["/settings?tab=charging#offpeak", "charging", "offpeak"],
  ["/settings?tab=charging#networks", "charging", "networks"],
  ["/settings#planner", "planner", "planner"],
  ["/settings#costs", "planner", "costs"],
  ["/settings?tab=notifications", "notifications", "notifications"],
  ["/settings?tab=account#r2-arrival", "notifications", "r2-arrival"],
  ["/settings?tab=account#appearance", "app", "appearance"],
  ["/settings#export", "data", "export"],
  ["/settings?tab=data#import", "data", "import-history"],
  ["/settings#danger", "data", "danger"],
  ["/settings?tab=data&section=delete", "data", "danger"],
];

async function signedIn(page: Page, opts: Parameters<typeof stubApi>[1] = {}) {
  await stubApi(page, { admin: false, ...opts });
  // A server that offers the outside temperature, so its card is there.
  await page.route("**/api/settings/ambient-temp", (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ enabled: false }) }));
  // A server with the reminders, so the R2 month is there.
  await page.route("**/api/settings/engagement", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ timezone: "", timezone_stored: false, weekly_recap: false, trip_recap: false, plug_threshold_pct: 40, plug_remind_at: "20:00", r2_arrival_month: null }) }),
  );
  // A server that bills, so the Plan card is there.
  await page.route("**/api/auth/me", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user_id: "u-sample", username: "sample@example.com", role: "user", onboarding_completed: true, plan: "free", plan_source: null, plan_period_end: null, plan_trial_ends: null, plan_ended_at: null, plan_ended_source: null, billing_enabled: true, history_days: 90 }) }),
  );
}

for (const w of [393, 1280] as const) {
  test(`one way into Settings: the account's circle, not a link under Truck · ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 852 });
    await signedIn(page);
    await page.goto("/truck");
    const button = page.locator("header").getByRole("link", { name: "Settings" });
    await expect(button.locator("[data-account-avatar]")).toHaveText("S");
    await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(1);
    await expect(page.getByRole("navigation", { name: "Truck sections" })).toHaveCount(0);
    const box = (await button.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await button.click();
    await expect(page).toHaveURL(/\/settings/);
    await expect(button).toHaveAttribute("aria-current", "page");
    // The first group starts with who is signed in and how the Rivian connection is doing.
    const you = page.locator("#you");
    await expect(you).toContainText("sample@example.com");
    await expect(you).toContainText("Rivian connected");
    await expect(you.getByRole("button", { name: "Sign out of Rivolt" })).toBeVisible();
    const tabs = page.locator("#you").locator("xpath=preceding-sibling::div[1]").getByRole("button");
    await expect(tabs).toHaveText(GROUPS);
    // Nothing is wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test(`every old link opens the group its card now lives in · ${w}px`, async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: w, height: 852 });
    await signedIn(page);
    for (const [link, group, card] of LINKS) {
      await page.goto(link);
      await expect(page.locator(`#${card}`), link).toBeInViewport();
      await expect(page, link).toHaveURL(new RegExp(`[?&]tab=${group}(&|#|$)`));
    }
  });
}

test("the reconnect state says so in the first card", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await signedIn(page, { rivian: "reauth" });
  await page.goto("/settings");
  await expect(page.locator("#you")).toContainText("Rivian sign-in expired");
});

test("an account whose truck access was refused still reaches Settings from the circle", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await signedIn(page, { accessRefused: true, nowEndpoint: true });
  await page.goto("/");
  await expect(page.getByTestId("access-refused")).toBeVisible();
  await page.locator("header").getByRole("link", { name: "Settings" }).click();
  await expect(page.locator("#you")).toContainText("sample@example.com");
  await expect(page.locator("#you")).toContainText("Rivian isn't giving access to this truck");
  await expect(page.locator("#you")).not.toContainText("Rivian connected");
});

for (const w of [393, 1280] as const) {
  test(`the demo has the same way in, with the plain figure · ${w}px`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 852 });
    await stubApi(page, { signedIn: false, demo: true });
    await page.goto("/demo/truck");
    const button = page.locator("header").getByRole("link", { name: "Settings" });
    await expect(button.locator("[data-account-avatar] svg")).toBeVisible();
    await expect(page.getByRole("link", { name: "Settings" })).toHaveCount(1);
    await button.click();
    await expect(page).toHaveURL(/\/demo\/settings/);
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
    await expect(page.locator("#you")).toHaveCount(0);
  });
}
