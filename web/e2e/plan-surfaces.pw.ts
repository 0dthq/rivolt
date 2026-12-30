import { expect, test, type Page } from "@playwright/test";
import { quiet } from "./settle";
import { stubApi } from "./stub";

// The plan banner and the paused view are chunks of their own. With those chunks slow, the banner must not push an already drawn page down,
// and a paused account must never be shown the normal page first.

const ME = { user_id: "u-sample", username: "sample@example.com", role: "user", onboarding_completed: true, billing_enabled: true };
const LAPSED = { ...ME, plan: "free", plan_ended_at: "2026-10-01T00:00:00Z", plan_ended_source: "stripe", history_days: 90 };
const PAUSED = { ...ME, plan: "free", plan_phase: "paused", recording_paused: true };
const CHUNK = /\/assets\/(PlanNotice|PausedView)-[\w-]+\.js$/;

// Every frame: where the first thing under the banner's place starts, whether the banner is there, and whether a page other than the paused view is drawn.
async function watch(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __frames: { top: number | null; banner: boolean; paused: boolean; page: boolean }[] };
    w.__frames = [];
    const tick = () => {
      const main = document.querySelector("[data-app-main]");
      if (main) {
        // The waiting spinner is not content: replacing it moves nothing a person was reading.
        const below = [...main.children].find((c) => !c.hasAttribute("data-plan-notice") && c.getAttribute("role") !== "status" && (c as HTMLElement).offsetHeight > 0);
        w.__frames.push({
          top: below ? below.getBoundingClientRect().top + window.scrollY : null,
          banner: !!main.querySelector("[data-plan-notice]"),
          paused: !!main.querySelector("[data-paused-view]"),
          page: [...main.querySelectorAll("h1, h2, [data-now-card], table, canvas")].some((e) => !e.closest("[data-paused-view], [data-plan-notice]")),
        });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: { top: number | null; banner: boolean; paused: boolean; page: boolean }[] }).__frames);

// The app holds a page for 3 s at most (WAIT_MS). Where a case is about what happens while it is held, the cap is put out of reach, so
// that how fast the machine is cannot decide the result.
const noCap = (page: Page) =>
  page.addInitScript(() => {
    const real = window.setTimeout.bind(window) as (fn: TimerHandler, ms?: number, ...args: unknown[]) => number;
    window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => real(fn, ms === 3000 ? 600_000 : ms, ...args)) as typeof window.setTimeout;
  });

// A first, quick visit (what a returning browser has had), then the watched one with the slow parts.
async function open(page: Page, me: Record<string, unknown>, path: string, how: "slow chunk" | "slow account" | "gone" = "slow chunk") {
  await stubApi(page);
  let slow = false;
  await page.route("**/api/auth/me", async (r) => {
    if (slow && how === "slow account") await new Promise((done) => setTimeout(done, 1500));
    await r.fulfill({ json: me });
  });
  await page.route(CHUNK, async (r) => {
    if (slow && how === "gone") return r.fulfill({ status: 404, body: "gone" });
    if (slow && how === "slow chunk") await new Promise((done) => setTimeout(done, 1500));
    // Not kept, so that the second visit asks again.
    const res = await r.fetch();
    await r.fulfill({ response: res, headers: { ...res.headers(), "cache-control": "no-store" } });
  });
  await page.goto(path);
  await expect(page.locator("[data-paused-view], [data-plan-notice]").first()).toBeVisible();
  slow = true;
  if (how !== "gone") await noCap(page);
  await watch(page);
  await page.reload();
}

for (const width of [393, 1280]) {
  for (const path of ["/", "/activity", "/money"]) {
    for (const how of ["slow chunk", "slow account"] as const) test(`lapsed banner does not push ${path} · ${width}px · ${how}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 852 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await open(page, LAPSED, path, how);
      await expect(page.locator("[data-plan-notice]")).toBeVisible();
      await quiet(page);
      const seen = await frames(page);
      const tops = seen.map((f) => f.top).filter((t): t is number => t != null);
      expect(Math.max(...tops) - Math.min(...tops), `tops seen ${[...new Set(tops.map(Math.round))]}`).toBeLessThanOrEqual(2);
      await ctx.close();
    });

    for (const how of ["slow chunk", "slow account"] as const) test(`paused account never sees ${path} · ${width}px · ${how}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width, height: 852 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await open(page, PAUSED, path, how);
      await expect(page.getByRole("heading", { name: "Recording is paused" })).toBeVisible();
      expect((await frames(page)).filter((f) => f.page && !f.paused)).toEqual([]);
      await ctx.close();
    });
  }
}

test("a paused view that cannot be loaded says so, never the page", async ({ page }) => {
  await open(page, PAUSED, "/", "gone");
  await expect(page.getByRole("heading", { name: "Recording is paused" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  // asset-guard reloads at most twice; the page then stays put.
  await quiet(page, { stillFor: 3000 });
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
});

test("a banner that cannot be loaded leaves the page working", async ({ page }) => {
  await open(page, LAPSED, "/money", "gone");
  await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible({ timeout: 20_000 });
  await quiet(page, { stillFor: 3000 });
  await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible();
  await expect(page.getByText("Something went wrong")).toHaveCount(0);
});

// An account with no banner to show is not held back for one: its page is drawn while whoami has not answered yet.
for (const [name, me, dismissed] of [
  ["a trial with 20 days left", { ...ME, plan: "pro", plan_phase: "trial", plan_trial_ends: new Date(Date.now() + 20 * 86_400_000).toISOString() }, ""],
  ["a lapsed account that dismissed its banner", LAPSED, LAPSED.plan_ended_at],
] as const) {
  test(`${name} waits for nothing`, async ({ page }) => {
    await noCap(page);
    if (dismissed) await page.addInitScript((id) => localStorage.setItem("rivolt.planNotice.dismissed", id), dismissed);
    await stubApi(page);
    const gate: { held?: Promise<void> } = {};
    await page.route("**/api/auth/me", async (r) => {
      await gate.held;
      await r.fulfill({ json: me });
    });
    await page.goto("/money");
    await quiet(page);
    let release = () => {};
    gate.held = new Promise<void>((done) => (release = done));
    await page.reload();
    await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible();
    release();
  });
}

// A whoami that never answers must not keep the page away: an account that does wait for its banner waits only so long.
for (const [name, me] of [["lapsed", LAPSED], ["paused", PAUSED]] as const) {
  test(`a ${name} account whose whoami hangs still gets its page`, async ({ page }) => {
    await stubApi(page);
    let hang = false;
    await page.route("**/api/auth/me", async (r) => {
      if (!hang) await r.fulfill({ json: me });
    });
    await page.goto("/money");
    await expect(page.locator("[data-paused-view], [data-plan-notice]").first()).toBeVisible();
    hang = true;
    await page.reload();
    // The frame is there while the page is held.
    await expect(page.getByRole("navigation", { name: "Primary" }).first()).toBeVisible();
    await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible({ timeout: 8_000 });
  });
}

test("an answer that comes after the cap still shows the paused view", async ({ page }) => {
  await stubApi(page);
  const gate: { held?: Promise<void> } = {};
  await page.route("**/api/auth/me", async (r) => {
    await gate.held;
    await r.fulfill({ json: PAUSED });
  });
  await page.goto("/money");
  await expect(page.locator("[data-paused-view]")).toBeVisible();
  let release = () => {};
  gate.held = new Promise<void>((done) => (release = done));
  await page.reload();
  await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible({ timeout: 8_000 });
  release();
  await expect(page.locator("[data-paused-view]")).toBeVisible();
});

test("a whoami that fails draws the page without waiting for the cap", async ({ page }) => {
  await stubApi(page);
  let fail = false;
  await page.route("**/api/auth/me", (r) => (fail ? r.fulfill({ status: 500, body: "down" }) : r.fulfill({ json: LAPSED })));
  await page.goto("/money");
  await expect(page.locator("[data-plan-notice]")).toBeVisible();
  fail = true;
  await noCap(page);
  await page.reload();
  await expect(page.locator("[data-app-main] h1, [data-app-main] h2").first()).toBeVisible();
});
