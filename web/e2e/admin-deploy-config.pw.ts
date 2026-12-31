import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "./axe";
import { quiet } from "./settle";
import { stubApi, stubAdminUsers } from "./stub";
import { e2eNow } from "./clock";

// /admin/settings/deploy: whether every server part runs one release with the settings Git gives it, what a release changed, and one table
// of settings by part, with hidden settings shown only as why.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const H = 3_600_000;
const ago = (ms: number) => new Date(e2eNow() - ms).toISOString();
type V = { name: string; value?: string; state?: string };
const v = (name: string, value?: string, state = "secret"): V => (value === undefined ? { name, state } : { name, value });
const COMMON: V[] = [
  v("RIVOLT_BASE_URL", "https://rivolt.example.test"), v("RIVOLT_KEK"), v("RIVOLT_MAIL_PROVIDER", "cloudflare"), v("RIVOLT_PRO_ONLY_FROM", "2026-12-16T06:00:00Z"),
  v("RIVOLT_SECURE_COOKIE", "true"), v("RIVOLT_SINGLE_OWNER", "1"), v("RIVOLT_SOMETHING_NEW", undefined, "not_cleared"), v("RIVOLT_WS_FAST_REOPEN", "1"),
];
const CONNS: Record<string, string> = { ingest: "8", api: "12", jobs: "5", all: "5" };
const vars = (role: string, site = "lab", extra: V[] = []) =>
  [...COMMON, v("RIVOLT_DB_MAX_CONNS", CONNS[role]), v("RIVOLT_ROLE", role), v("RIVOLT_SITE", site), ...extra].sort((a, b) => a.name.localeCompare(b.name));
const report = (pod: string, role: string, over: Record<string, unknown> = {}) => ({
  pod, site: "lab", role, version: "1.5.50", admin_only: false, demo: false, started_at: ago(H), running: true, vars: vars(role, "lab", [v("RIVOLT_RADAR", "1")]), ...over,
});
const HEALTHY = [report("rivolt-ingest-1", "ingest"), report("rivolt-api-7c9", "api"), report("rivolt-api-2b1", "api"), report("rivolt-jobs-1", "jobs"), report("rivolt-admin-1", "all", { admin_only: true })];
const OLD = ["ingest", "api", "jobs"].map((role) => report(`rivolt-${role}-old`, role, { version: "1.5.49", running: false, started_at: ago(30 * H), vars: vars(role, "lab", [v("RIVOLT_GONE", "30s")]) }));
// Git gives both sites the same settings but the site's own name, and RIVOLT_RADAR to lab only.
const EXPECTED = ["lab", "cloud"].flatMap((site) => ["ingest", "api", "jobs"].map((role) => ({ site, role, vars: [...COMMON.filter((x) => x.value !== undefined), v("RIVOLT_DB_MAX_CONNS", CONNS[role]), v("RIVOLT_ROLE", role), v("RIVOLT_SITE", site), ...(site === "lab" ? [v("RIVOLT_RADAR", "1")] : [])] })));
const config = (reports: unknown[] = [...HEALTHY, ...OLD], expected: unknown[] = EXPECTED) => ({ reports, expected, keep_days: 30, max: 400 });

async function open(page: Page, setup?: (page: Page, calls: string[]) => Promise<void>) {
  const calls: string[] = [];
  await stubApi(page);
  await stubAdminUsers(page, []);
  await page.route("**/api/admin/config/deploy", (r) => {
    calls.push("deploy");
    return r.fulfill({ json: config() });
  });
  if (setup) await setup(page, calls); // registered last, so these routes win
  await page.goto("/admin/settings/deploy");
  return calls;
}

async function axe(page: Page) {
  const ax = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  const summary = ax.violations.map((x) => `${x.id}: ${x.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ")}`);
  expect(summary, summary.join("\n")).toEqual([]);
}

const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

const off = () => config([...HEALTHY.slice(0, 3), report("rivolt-jobs-1", "jobs", { vars: vars("jobs", "lab", [v("RIVOLT_RADAR", "1")]).map((x) => (x.name === "RIVOLT_DB_MAX_CONNS" ? v(x.name, "9") : x)) }), HEALTHY[4], ...OLD]);
const answer = (page: Page, json: unknown) => page.route("**/api/admin/config/deploy", (r) => r.fulfill({ json }));

for (const theme of ["dark", "light"] as const) {
  for (const w of [390, 1280] as const) {
    test(`deploy config · ${w}px · ${theme}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: 900 }, colorScheme: theme });
      const page = await ctx.newPage();
      await page.addInitScript(([t]) => localStorage.setItem("rivolt.theme", t), [theme]);
      await open(page);
      await expect(page.locator("[data-deploy-headline]")).toContainText("settings as expected");
      expect(await overflows(page)).toBe(false);
      await axe(page);
      await page.screenshot({ path: path.join(SHOTS, `admin-deploy-config-${w}-${theme}.png`), fullPage: true });
      await ctx.close();
    });
  }
}

const row = (page: Page, name: string) => page.locator(`[data-var=${name}] [data-line]`);
const sideways = (page: Page) => page.locator("[data-deploy-table]").evaluate((t) => [t, ...t.querySelectorAll("*")].some((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== "visible"));

test("all well: one line, two columns, a value once unless parts differ, hidden settings saying why", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("navigation", { name: "Settings tabs" }).getByRole("link", { name: "Deploy", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-deploy-headline]")).toHaveText("v1.5.50 is running everywhere, settings as expected.");
  await expect(page.locator("[data-deploy-warnings]")).toHaveCount(0);
  await expect(page.locator("[data-deploy-table] thead th")).toHaveText(["Setting", "Value"]);
  await expect(page.getByText("Change these in Git (rivolt-infra). The cloud standby runs no pods; its values come from Git.")).toBeVisible();
  await expect(row(page, "RIVOLT_DB_MAX_CONNS")).toHaveText(["8 ingest", "12 api", "5 jobs, lab admin"]);
  await expect(row(page, "RIVOLT_SITE")).toHaveText(["lab", "cloud"]);
  await expect(row(page, "RIVOLT_BASE_URL")).toHaveText(["https://rivolt.example.test"]);
  await expect(row(page, "RIVOLT_RADAR")).toHaveText(["1 lab", "not set cloud"]);
  await expect(row(page, "RIVOLT_SINGLE_OWNER")).toHaveText(["1"]);
  await expect(page.locator("[data-var] th").first()).toHaveText("RIVOLT_RADAR");
  await expect(row(page, "RIVOLT_KEK").first()).toHaveText("secret, set");
  await expect(row(page, "RIVOLT_SOMETHING_NEW").first()).toHaveText("not cleared yet");
  await expect(page.locator("[data-off=true]")).toHaveCount(0);
});

test("only differences leaves out what is the same everywhere", async ({ page }) => {
  const same = [report("rivolt-api-1", "api"), report("rivolt-jobs-1", "jobs")];
  await open(page, (p) => answer(p, config(same, EXPECTED.filter((e) => e.role !== "ingest"))));
  await expect(page.locator("[data-var=RIVOLT_KEK]")).toHaveCount(1);
  await expect(row(page, "RIVOLT_KEK")).toHaveText(["secret, set"]);
  await page.getByRole("checkbox", { name: "Only differences" }).check();
  await expect(page.locator("[data-var] th")).toHaveText(["RIVOLT_RADAR", "RIVOLT_SITE"]);
});

test("a long list breaks after a comma and is folded after three lines", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await ctx.newPage();
  const list = Array.from({ length: 30 }, (_, i) => `switch_number_${i}`).join(",");
  await open(page, (p) => answer(p, config([report("rivolt-api-1", "api", { vars: [v("RIVOLT_DESIGN_PREVIEW", list)] })], [])));
  const cell = page.locator("[data-var=RIVOLT_DESIGN_PREVIEW] [data-value]");
  const show = page.getByRole("button", { name: "Show all" });
  await expect(show).toBeVisible();
  const height = async () => (await cell.boundingBox())!.height;
  const folded = await height();
  expect(folded).toBeLessThan(80);
  // no item is cut in two: each is one box
  expect(await cell.locator("[data-item]").evaluateAll((items) => items.filter((e) => e.getClientRects().length > 1).length)).toBe(0);
  await show.click();
  expect(await height()).toBeGreaterThan(folded);
  await expect(page.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  await ctx.close();
});

test("search finds a setting by name or by value", async ({ page }) => {
  await open(page);
  const box = page.getByRole("searchbox", { name: "Search settings or values" });
  await box.fill("cookie");
  await expect(page.locator("[data-var]")).toHaveCount(1);
  await box.fill("cloudflare");
  await expect(page.locator("[data-var]")).toHaveCount(1);
  await expect(page.locator("[data-var]")).toHaveAttribute("data-var", "RIVOLT_MAIL_PROVIDER");
});

test("what a release changed, with earlier releases folded", async ({ page }) => {
  await open(page);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["What changed", "Settings"]);
  await expect(page.locator("[data-deploy-changes] li")).toHaveText([/^Removed RIVOLT_GONE \(/, /^Added RIVOLT_RADAR: 1 \(/]);
});

test("only releases that changed a setting are listed, five of them, the rest under one line", async ({ page }) => {
  // 1.5.41 to 1.5.49, each adding one setting to the one before it, but 1.5.48, which changes nothing.
  const has = [1, 2, 3, 4, 5, 6, 7, 7, 8];
  const older = has.map((n, i) => {
    const extra = Array.from({ length: n }, (_, k) => v(`RIVOLT_N${k + 1}`, "1"));
    return report(`rivolt-api-${i}`, "api", { version: `1.5.${41 + i}`, running: false, started_at: ago((100 - i) * H), vars: vars("api", "lab", [v("RIVOLT_RADAR", "1"), ...extra]) });
  });
  await open(page, (p) => answer(p, config([...HEALTHY, ...older])));
  const names = page.locator("[data-deploy-changes] [data-deploy-release] p:first-child span");
  const earlier = page.locator("[data-deploy-changes] details");
  await expect(names.filter({ visible: true })).toHaveText(["v1.5.50", "v1.5.49", "v1.5.47", "v1.5.46", "v1.5.45"]);
  await expect(earlier.locator("summary")).toHaveText(["Earlier releases"]);
  await expect(page.getByText("Feature switches aren't listed here.", { exact: true })).toBeVisible();
  await earlier.locator("summary").click();
  await expect(earlier.locator("[data-deploy-release] p:first-child span")).toHaveText(["v1.5.44", "v1.5.43", "v1.5.42"]);
  await axe(page);
});

test("when no release changed a setting, one line says so", async ({ page }) => {
  await open(page, (p) => answer(p, config(HEALTHY)));
  await expect(page.locator("[data-deploy-changes]")).toHaveText(/^No start-up setting changed since \w{3} \d+\. Feature switches aren't listed here\.$/);
});

test("a setting changed between two starts of one version says on which day", async ({ page }) => {
  const before = report("rivolt-api-0", "api", { running: false, started_at: ago(50 * H), vars: vars("api", "lab", [v("RIVOLT_RADAR", "1"), v("RIVOLT_GONE", "30s")]) });
  await open(page, (p) => answer(p, config([...HEALTHY, before])));
  await expect(page.locator("[data-deploy-release] p:first-child")).toHaveText(/^v1\.5\.50, changed on \w{3} \d+, same version$/);
  await expect(page.locator("[data-deploy-changes] li")).toHaveText([/^Removed RIVOLT_GONE \(lab api\)$/]);
});

test("a fault is named at the top and its cell is marked", async ({ page }) => {
  await open(page, (p) => answer(p, off()));
  await expect(page.locator("[data-deploy-headline]")).toHaveText("1 setting differs from Git.");
  await expect(page.locator("[data-deploy-warnings] li")).toHaveText(["lab jobs: RIVOLT_DB_MAX_CONNS is 9, Git says 5."]);
  await expect(page.locator("[data-line][data-off=true]")).toHaveText(["9 lab jobs Git says 5"]);
  await expect(page.locator("[data-var]").first()).toHaveAttribute("data-var", "RIVOLT_DB_MAX_CONNS");
  await axe(page);
});

for (const [name, url, ready] of [["deploy config", "/admin/settings/deploy", "[data-deploy-headline]"], ["live activity", "/admin/fleet/activity", "[data-admin-activity] li"]] as const) {
  test(`${name}: keyboard focus stays on Refresh while it reloads`, async ({ page }) => {
    await open(page, async (p) => {
      await p.route("**/api/admin/config/deploy", async (r) => {
        await new Promise((ok) => setTimeout(ok, 400));
        return r.fulfill({ json: config() });
      });
      await p.route("**/api/admin/fleet/activity**", async (r) => {
        await new Promise((ok) => setTimeout(ok, 400));
        return r.fulfill({ json: { window_hours: 24, next_before: null, items: [{ at: ago(H), key: "d1", kind: "drive", user_id: "u2", detail: { minutes: 23 } }] } });
      });
    });
    if (url !== "/admin/settings/deploy") await page.goto(url);
    await expect(page.locator(ready).first()).toBeVisible();
    const btn = page.getByRole("button", { name: "Refresh" });
    await btn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Refreshing…" })).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByRole("button", { name: "Refreshing…" })).toBeFocused();
    await expect(page.getByRole("button", { name: "Refresh" })).toBeFocused();
  });
}

test("empty and error states, and both pass axe", async ({ page }) => {
  await open(page, (p) => answer(p, config([], [])));
  await expect(page.locator("[data-deploy-headline]")).toHaveText("No server part is reporting.");
  await axe(page);
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await open(page, async (p) => {
    await p.route("**/api/admin/config/deploy", (r) => r.fulfill({ status: 500, json: { error: "boom" } }));
  });
  await expect(page.locator("[data-admin-deploy]").getByRole("alert")).toContainText("Couldn't load the deploy config");
  await expect(page.locator("[data-var]")).toHaveCount(0);
  await axe(page);
});

test("the cap note shows when the server returned its maximum", async ({ page }) => {
  await open(page, async (p) => {
    await p.route("**/api/admin/config/deploy", (r) => r.fulfill({ json: { ...config(), max: 3 } }));
  });
  await expect(page.getByText("Only the latest 3 pods are read.")).toBeVisible();
});

test("Refresh reloads once, even on a double click", async ({ page }) => {
  const calls = await open(page, async (p, c) => {
    await p.route("**/api/admin/config/deploy", async (r) => {
      c.push("deploy");
      await new Promise((ok) => setTimeout(ok, 400));
      return r.fulfill({ json: config() });
    });
  });
  await expect(page.locator("[data-deploy-headline]")).toBeVisible();
  expect(calls).toHaveLength(1);
  await page.getByRole("button", { name: "Refresh" }).dblclick();
  await quiet(page); // the reload is answered, and so is a second one if the double click asked for it
  await expect(page.getByRole("button", { name: "Refresh" })).toBeEnabled();
  expect(calls).toHaveLength(2);
});

test("390: nothing scrolls sideways, and names break at an underscore", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await ctx.newPage();
  await open(page, (p) => answer(p, config([report("rivolt-api-1", "api", { vars: [v("RIVOLT_APPLE_IAP_SANDBOX_MIN_BUILD", "1"), v("RIVOLT_ADMIN_URL", "https://admin.rivolt.example/a-long-address")] })], [])));
  await expect(page.locator("[data-var]")).toHaveCount(2);
  expect(await overflows(page)).toBe(false);
  expect(await sideways(page)).toBe(false);
  // every piece of a value between / . , and of a name between underscores is on one line
  expect(await page.locator("[data-item]").evaluateAll((items) => items.filter((e) => e.getClientRects().length > 1).length)).toBe(0);
  expect(await page.locator("[data-name-part]").evaluateAll((parts) => parts.filter((e) => e.getClientRects().length > 1).length)).toBe(0);
  await ctx.close();
});

test("390: server text is shown as text and long tokens never widen the page", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await ctx.newPage();
  const long = "x".repeat(200);
  await open(page, (p) => answer(p, config([report(`<b>pod</b>${long}`, "api", { version: `<img src=x onerror="window.__pwned=1">`,
    vars: [v(`RIVOLT_${"Y".repeat(80)}`, long), v("RIVOLT_<i>N</i>", "<u>v</u>")] }), report("p2", "jobs", { site: "s".repeat(120) })], [])));
  await expect(page.locator("[data-admin-deploy]")).toContainText(`<img src=x onerror="window.__pwned=1">`);
  await expect(page.locator("[data-admin-deploy]")).toContainText("<u>v</u>");
  await expect(page.locator("[data-admin-deploy] img, [data-admin-deploy] b, [data-admin-deploy] i, [data-admin-deploy] u")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  expect(await overflows(page)).toBe(false);
  await ctx.close();
});
