import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "./axe";
import { stubApi } from "./stub";
import { currentMonth, ledgerMonthFixture, ledgerSummaryFixture, shiftMonth } from "../src/lib/ledger";
import { e2eNow } from "./clock";

// Off-peak savings on Money: what moving home charging into the user's off-peak windows could have saved, always an estimate,
// with the left-out sessions named, and plain states when the schedule or the home rate is missing.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const NOW = new Date(e2eNow());
const LAST = shiftMonth(currentMonth(NOW), -1);

async function open(page: Page, answer: (month: string) => object, asked: string[], opts: { card?: boolean } = {}) {
  await stubApi(page, { scenario: "parked" });
  // A returning visit: with no room remembered, a late card stays out until the next one.
  await page.addInitScript(() => window.localStorage.setItem(`rivolt.moneyRoom.savings.${window.innerWidth}`, "200"));
  await page.route("**/api/ledger/monthly**", (r) => r.fulfill({ json: ledgerMonthFixture(currentMonth(NOW), NOW) }));
  await page.route("**/api/ledger/savings**", (r) => {
    const m = new URL(r.request().url()).searchParams.get("month") ?? "";
    asked.push(m);
    return r.fulfill({ json: answer(m) });
  });
  await page.goto("/money");
  if (opts.card !== false) await expect(page.locator("[data-savings]")).toBeVisible();
}

for (const v of [
  { w: 390, scheme: "dark" as const },
  { w: 1280, scheme: "light" as const },
]) {
  test(`savings: the estimate, the left-out sessions, last month then this month · ${v.w}px ${v.scheme}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: v.w, height: 900 }, colorScheme: v.scheme });
    const page = await ctx.newPage();
    const asked: string[] = [];
    await open(page, (m) => ({ month: m, currency: "USD", could_have_saved: 12.4, sessions_moved: 9, sessions_left_out: 3, left_out_reasons: { no_cheaper_hours: 2, plugged_in_too_briefly: 1 }, sessions_considered: 12, basis: "Cheapest window that fits inside each session.", as_charged_total: 40, if_moved_total: 27.6 }), asked);
    const card = page.locator("[data-savings]");
    await expect.poll(() => asked).toContain(LAST); // the card can be up from the first answer before the last-month request has gone
    await expect(card).toContainText("Moving 9 home charges into your off-peak windows could have saved about $12.40 (estimate).");
    await expect(card).toContainText("3 sessions could not be moved and are left out.");
    await expect(card).toContainText("Why: already at the cheapest hours it could use (2); plugged in too briefly for the charge to fit in one stretch (1).");
    await expect(card).toContainText("Based on 12 home charges.");
    await expect(card).toContainText("Cheapest window that fits inside each session.");
    await expect(card).toContainText("as charged $40.00 · if moved $27.60 (estimate)");
    await expect(card).not.toContainText(/overpaid|wasted/i);
    await expect(card).toContainText("Rivolt never changes charging on the truck");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include("[data-savings]").analyze()).violations.filter((x) => x.impact === "serious" || x.impact === "critical")).toEqual([]);
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, `savings-${v.w}-${v.scheme}.png`), fullPage: true });
    await page.getByRole("button", { name: "This month so far" }).click();
    await expect.poll(() => asked).toContain(currentMonth(NOW));
    await ctx.close();
  });
}

test("savings: states with no number say what is missing and link to it", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  let needs = "offpeak_schedule";
  await open(page, () => ({ needs }), []);
  const card = page.locator("[data-savings]");
  await expect(card).toContainText("Add your off-peak hours and rate");
  await expect(card.getByRole("link", { name: "Set off-peak hours" })).toHaveAttribute("href", /settings\?tab=charging#offpeak/);
  await expect(card).not.toContainText("$");
  needs = "home_rate";
  await page.reload();
  await expect(card).toContainText("Set your home rate first");
  needs = "more_home_sessions";
  await page.reload();
  await expect(card).toContainText("A few more home charges are needed");
  // The way out for someone with no off-peak hours at all.
  needs = "offpeak_schedule";
  await page.reload();
  await expect(card.locator("[data-savings-flat-link]")).toHaveAttribute("href", /settings\?tab=charging#offpeak/);
  await ctx.close();
});

test("savings: a server without the endpoint shows no card", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await stubApi(page, { scenario: "parked" });
  await page.route("**/api/ledger/monthly**", (r) => r.fulfill({ json: ledgerMonthFixture(currentMonth(NOW), NOW) }));
  await page.route("**/api/ledger/savings**", (r) => r.fulfill({ status: 404, json: { error: "not found" } }));
  await page.goto("/money");
  await expect(page.getByRole("region", { name: "Statement" })).toBeVisible();
  await expect(page.locator("[data-savings]")).toHaveCount(0);
  await ctx.close();
});

test("share statement: the off-peak share toggle shows only with a share, and is off every time it opens", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, (m) => ({ month: m, currency: "USD", could_have_saved: 5, sessions_moved: 4, sessions_left_out: 0, offpeak_share_pct: 61.6, offpeak_share_sessions: 9 }), []);
  await page.getByRole("button", { name: "Share statement" }).first().click();
  const sheet = page.locator("[data-share-sheet]");
  const toggle = sheet.getByLabel(/Include off-peak share/);
  await expect(toggle).not.toBeChecked();
  await expect(sheet).toContainText("No rates, no dollars, no times.");
  await toggle.check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Share statement" }).first().click();
  await expect(sheet.getByLabel(/Include off-peak share/)).not.toBeChecked();
  expect((await new AxeBuilder({ page }).include("[data-share-sheet]").analyze()).violations.filter((x) => x.impact === "serious" || x.impact === "critical")).toEqual([]);
  await ctx.close();
});

test("share statement: no share from the server, no toggle", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, (m) => ({ month: m, currency: "USD", could_have_saved: 5, sessions_moved: 4, sessions_left_out: 0 }), []);
  await page.getByRole("button", { name: "Share statement" }).first().click();
  await expect(page.locator("[data-share-sheet]").getByLabel(/Include cost/)).toBeVisible();
  await expect(page.locator("[data-share-sheet]").getByLabel(/off-peak/i)).toHaveCount(0);
  await ctx.close();
});

test("flat rate: no Off-peak savings card at all, and the share sheet has no off-peak toggle", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, () => ({ version: 1, flat_rate: true, reason: "flat_rate", basis: "You said your electricity is one flat rate, so there are no off-peak hours." }), [], { card: false });
  await expect(page.getByRole("button", { name: "Share statement" }).first()).toBeVisible();
  await expect(page.locator("[data-savings]")).toHaveCount(0);
  await expect(page.getByText("Off-peak savings")).toHaveCount(0);
  await expect(page.getByText("one flat rate")).toHaveCount(0);
  await page.getByRole("button", { name: "Share statement" }).first().click();
  await expect(page.locator("[data-share-sheet]").getByLabel(/off-peak/i)).toHaveCount(0);
  await ctx.close();
});

test("share nudge: shown once under the statement, 'Not now' removes it for good, and it opens the same masked sheet", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, (m) => ({ month: m, currency: "USD", could_have_saved: 5, sessions_moved: 4, sessions_left_out: 0 }), []);
  const nudge = page.locator("[data-share-nudge]");
  await expect(nudge).toBeVisible();
  await expect(nudge).toContainText("Share what charging cost this month");
  await expect(nudge).toContainText("Nothing is posted");
  await nudge.getByRole("button", { name: "Not now" }).click();
  await expect(nudge).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-savings]")).toBeVisible();
  await expect(page.locator("[data-share-nudge]")).toHaveCount(0);
  // The sheet itself still works from the header button, cost off.
  await page.getByRole("button", { name: "Share statement" }).first().click();
  await expect(page.getByRole("dialog").getByRole("checkbox", { name: /Include cost/ })).not.toBeChecked();
  await ctx.close();
});

test("share nudge: its button opens the sheet and uses the nudge up", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark" });
  const page = await ctx.newPage();
  await open(page, (m) => ({ month: m, currency: "USD", could_have_saved: 5, sessions_moved: 4, sessions_left_out: 0 }), []);
  await page.locator("[data-share-nudge]").getByRole("button", { name: "Share statement" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("[data-share-nudge]")).toHaveCount(0);
  await ctx.close();
});

// The receipts carry buttons: once they are on screen nothing is put above them (KeptRoom).
const SAVED = { month: LAST, currency: "USD", could_have_saved: 12.4, sessions_moved: 9, sessions_left_out: 0, sessions_considered: 12 };

// Opens Money with the savings and off-peak answers held back, and reads the first receipt's place in the document (so the browser holding the
// scroll cannot hide a move).
async function held(page: Page) {
  const gate = { release: () => {}, saved: true };
  let wait = Promise.resolve();
  const hold = () => (wait = new Promise<void>((done) => (gate.release = done)));
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page, { scenario: "parked" });
  await page.route("**/api/ledger/monthly**", (r) => r.fulfill({ json: ledgerMonthFixture(currentMonth(NOW), NOW) }));
  await page.route("**/api/settings/charging/", (r) => r.fulfill({ json: { home_price_per_kwh: 0.11, home_currency: "USD" } }));
  await page.route("**/api/settings/charging/offpeak", async (r) => {
    await wait;
    await r.fulfill({ json: { configured: !gate.saved } });
  });
  await page.route("**/api/ledger/savings**", async (r) => {
    await wait;
    await r.fulfill(gate.saved ? { json: SAVED } : { status: 404, json: {} });
  });
  const first = page.locator("[data-ui-area=m-receipts] li").first();
  const place = () => first.evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  const visit = async (saved: boolean) => {
    gate.saved = saved;
    hold();
    await page.goto("/money");
    await expect(first).toBeVisible();
    await expect(page.getByRole("region", { name: "Statement" })).toBeVisible();
    return place();
  };
  // Lets the answers through and waits until the page has drawn them.
  const answer = async () => {
    const savings = page.waitForResponse("**/api/ledger/savings**");
    gate.release();
    await (await savings).finished();
    if (gate.saved) await expect(page.locator("[data-savings]")).toContainText("could have saved");
    else await expect(page.locator("[data-savings]")).toHaveCount(0);
  };
  return { visit, answer, place, gate, hold };
}

test("receipts stay put: a first visit leaves the late card and prompt out, the next one keeps their room", async ({ page }) => {
  const { visit, answer, place } = await held(page);
  const card = page.locator("[data-savings]");
  const prompt = page.locator("[data-offpeak-prompt]");

  let before = await visit(true);
  await answer();
  expect(await place()).toBe(before);
  await expect(card).toBeHidden();

  before = await visit(true);
  await answer();
  await expect(card).toBeVisible();
  expect(await place()).toBe(before);

  // Nothing to show any more: the room stays for this visit, and is not kept on the one after.
  before = await visit(false);
  await answer();
  expect(await place()).toBe(before);
  before = await visit(false);
  await answer();
  expect(await place()).toBe(before);

  // The off-peak prompt, the same way.
  before = await visit(true);
  await answer();
  expect(await place()).toBe(before);
  await expect(prompt).toBeHidden();
});

test("receipts stay put: a card taller than last time grows only before the person has touched the page", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem(`rivolt.moneyRoom.savings.${window.innerWidth}`, "100"));
  const { visit, answer, place } = await held(page);

  let before = await visit(true);
  await answer();
  expect(await place()).toBeGreaterThan(before);

  await page.evaluate(() => window.localStorage.setItem(`rivolt.moneyRoom.savings.${window.innerWidth}`, "100"));
  await page.addInitScript(() => window.localStorage.setItem(`rivolt.moneyRoom.savings.${window.innerWidth}`, "100"));
  before = await visit(true);
  await page.mouse.click(5, 400);
  await answer();
  expect(await place()).toBe(before);
});

// What else sits above the receipts is asked for before they are drawn.
for (const late of ["summary", "settings"] as const) {
  test(`receipts stay put: the ${late} answer cannot drop a line in over them`, async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { scenario: "parked" });
    await page.route("**/api/ledger/monthly**", (r) => r.fulfill({ json: ledgerMonthFixture(currentMonth(NOW), NOW) }));
    await page.route("**/api/settings/charging/", async (r) => {
      if (late === "settings") await held;
      await r.fulfill({ json: { home_price_per_kwh: 0.11, home_currency: "USD", home_price_source: "state_average" } });
    });
    await page.route("**/api/ledger/summary**", async (r) => {
      if (late === "summary") await held;
      await r.fulfill({ json: { ...ledgerSummaryFixture(12, NOW), to_confirm_count: 3 } });
    });
    const month = page.waitForResponse("**/api/ledger/monthly**");
    await page.goto("/money");
    await (await month).finished();
    await page.evaluate(() => new Promise((done) => setTimeout(done, 500)));
    const first = page.locator("[data-ui-area=m-receipts] li").first();
    const place = () => first.evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
    const early = (await first.isVisible()) ? await place() : null;
    release();
    await expect(late === "summary" ? page.getByRole("button", { name: "3 charges to confirm →" }) : page.locator("[data-home-rate-estimate]")).toBeVisible();
    await expect(first).toBeVisible();
    expect(await place()).toBe(early ?? (await place()));
  });
}

test("receipts stay put: a tap on the kept room does not give it up while the answer is out", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem(`rivolt.moneyRoom.savings.${window.innerWidth}`, "300"));
  const { visit, answer, place } = await held(page);
  const before = await visit(true);
  await page.locator("[data-ui-area=m-save]").click({ position: { x: 20, y: 20 } });
  expect(await place()).toBe(before);
  await answer();
  expect(await place()).toBe(before);
});

test("receipts stay put: a card drawn with the list keeps its height if it then goes away", async ({ page }) => {
  const { visit, answer, place, gate, hold } = await held(page);
  await visit(true);
  await answer();
  // Away and back inside the app six minutes later: the card is drawn from what was last answered, and the fresh answer says there is nothing to show.
  await page.getByRole("link", { name: "Truck", exact: true }).first().click();
  await page.clock.setFixedTime(new Date(NOW.getTime() + 6 * 60_000)); // the answer is stale after five minutes
  gate.saved = false;
  hold();
  await page.getByRole("link", { name: "Money", exact: true }).first().click();
  await expect(page.locator("[data-savings]")).toContainText("could have saved");
  const before = await place();
  await answer();
  expect(await place()).toBe(before);
});
