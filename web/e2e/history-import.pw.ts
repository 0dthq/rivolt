import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "./axe";
import { stubApi } from "./stub";

// Settings → Data → Import history: pick a source, add a file, check the preview, import, then undo it from the Imports list.
// The API is stubbed; the contract it follows is the one in history-import-design.md.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

const PREVIEW = {
  sha256: "ab".repeat(32),
  source: "tezlab",
  first: "2024-03-02T08:00:00Z",
  last: "2025-06-20T08:00:00Z",
  rows: 40,
  new_drives: 12,
  new_charges: 4,
  skipped: { overlaps_live: 3 },
  assumptions: { soc_scale: "percent", distance_unit: "mi", energy_unit: "kwh", tz: "America/Los_Angeles" },
  warnings: ["ambiguous_local_times"],
  sample: [{ kind: "drive", started_at: "2024-03-02T08:10:00Z", ended_at: "2024-03-02T08:40:00Z", distance_mi: 14.2, energy_kwh: 5.1, start_soc_pct: 80, end_soc_pct: 74 }],
};

async function setup(page: Page) {
  await stubApi(page, { historyImport: true });
  await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ id: "o1", rivian_vehicle_id: "veh-1", display_name: "Sample R1S", model: "R1S" }] } }));
  const state = { imports: [] as Record<string, unknown>[], undone: false, posts: [] as string[] };
  await page.route("**/api/import/preview", (r) => r.fulfill({ json: PREVIEW }));
  await page.route("**/api/import/commit", (r) => {
    const body = r.request().postData() ?? "";
    state.posts.push(body.includes(PREVIEW.sha256) ? "sha" : "nosha");
    state.imports = [{ id: "imp-1", source: "tezlab", started_at: "2025-07-01T12:00:00Z", rows: 40, drives: 12, charges: 4, first: PREVIEW.first, last: PREVIEW.last }];
    const nd = [{ type: "start", id: "imp-1", total: 16 }, { type: "progress", done: 8, total: 16 }, { type: "done", id: "imp-1", drives: 12, charges: 4, skipped: {} }].map((e) => JSON.stringify(e)).join("\n") + "\n";
    return r.fulfill({ status: 200, contentType: "application/x-ndjson", body: nd });
  });
  await page.route("**/api/imports", (r) => r.fulfill({ json: { imports: state.imports } }));
  await page.route("**/api/imports/imp-1/undo", (r) => {
    state.undone = true;
    // The server keeps the record and stamps undone_at.
    state.imports = state.imports.map((i) => ({ ...i, undone_at: "2025-07-01T12:30:00Z" }));
    return r.fulfill({ json: { drives: 12, charges: 4 } });
  });
  return state;
}

for (const w of [390, 1280] as const) {
  test(`import → undo · ${w}px`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: 900 } });
    const page = await ctx.newPage();
    const state = await setup(page);
    await page.goto("/settings?tab=data#import-history");
    const card = page.locator("[data-history-import]");
    await card.getByLabel("TezLab").check();
    await card.getByRole("button", { name: "Continue" }).click();
    await expect(card.getByText("Export from TezLab")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `import-files-${w}.png`) });
    await card.locator('input[type="file"]').setInputFiles([
      { name: "drives.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") },
      { name: "charges.csv", mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") },
    ]);
    await card.getByRole("button", { name: "Check file" }).click();
    await expect(card.getByText("12 drives and 4 charges will be added")).toBeVisible();
    await expect(card.getByText("3 skipped: already recorded by your vehicle")).toBeVisible();
    await expect(card.getByText(/clocks change/)).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `import-preview-${w}.png`), fullPage: true });
    await card.getByRole("button", { name: "Import", exact: true }).click();
    await expect(card.getByText("Added 12 drives, 4 charges.")).toBeVisible();
    expect(state.posts).toEqual(["sha"]);
    const list = page.locator("[data-imports-list]");
    await expect(list.getByText("12 drives, 4 charges")).toBeVisible();
    await list.getByRole("button", { name: /^Undo TezLab import/ }).click();
    await expect(list.getByText("This removes 12 drives and 4 charges. Notes or tags you added to them go too.")).toBeVisible();
    await page.screenshot({ path: path.join(SHOTS, `import-undo-${w}.png`), fullPage: true });
    await list.getByRole("button", { name: "Remove them" }).click();
    await expect(list.getByText(/^Undone /)).toBeVisible();
    expect(state.undone).toBe(true);
    // The wizard's banner follows the record: no stale "Added" after the undo.
    await expect(card.getByText("Removed 12 drives, 4 charges.")).toBeVisible();
    await expect(card.getByText("Added 12 drives, 4 charges.")).toHaveCount(0);
    await expect(card.getByRole("link", { name: "See drives" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
    const ax = await new AxeBuilder({ page }).include("#import-history").include("#imports").withTags(["wcag2a", "wcag2aa"]).analyze();
    const sum = ax.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
    expect(sum, sum.join("\n")).toEqual([]);
    await ctx.close();
  });
}

test("unrecognized columns show header names and a mail link", async ({ page }) => {
  await setup(page);
  await page.route("**/api/import/preview", (r) => r.fulfill({ status: 422, json: { error: "This file is not an export we can read: its columns do not match. We need for drives: start time (e.g. \"Started At\"). Nothing was imported.", code: "unknown_columns", header: ["foo", "bar"] } }));
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("TezLab").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("foo,bar\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  await expect(card.getByText("We need for drives: start time", { exact: false })).toBeVisible();
  await expect(card.getByText("foo, bar")).toBeVisible();
  await expect(card.getByRole("link", { name: "Send us this header line" })).toBeVisible();
});

const EF_PREVIEW = {
  ...PREVIEW,
  source: "electrafi",
  skipped: { overlaps_live: 3, unreadable_rows: 2 },
  assumptions: { tz: "America/Los_Angeles" },
  warnings: [],
  unreadable: [{ file: "drives-02.csv", lines: [118, 2041] }],
  sample: [
    PREVIEW.sample[0],
    { kind: "charge", started_at: "2024-03-02T19:00:00Z", ended_at: "2024-03-02T23:10:00Z", energy_kwh: 41.6, start_soc_pct: 42, end_soc_pct: 74 },
    { kind: "drive", started_at: "2024-03-03T09:05:00Z", ended_at: "2024-03-03T09:52:00Z", distance_mi: 31.7, energy_kwh: 12.4, start_soc_pct: 74, end_soc_pct: 65 },
  ],
};

const EF_FILES = ["drives-01", "charges-01", "drives-02", "charges-02", "drives-03", "charges-03"].map((n) => ({ name: `${n}.csv`, mimeType: "text/csv", buffer: Buffer.from("a,b\n1,2\n") }));

// ElectraFi's two endpoints, stubbed; with flag off the history import routes do not exist.
async function electrafiRoutes(page: Page, seen?: { imports: Record<string, unknown>[] }) {
  const state = { previews: 0, commits: [] as string[] };
  await page.route("**/api/vehicles/owned", (r) => r.fulfill({ json: { vehicles: [{ id: "o1", rivian_vehicle_id: "veh-1", display_name: "Sample R1S", model: "R1S", pack_kwh: 131 }] } }));
  await page.route("**/api/import/electrafi/preview", (r) => {
    state.previews++;
    return r.fulfill({ json: EF_PREVIEW });
  });
  await page.route("**/api/import/electrafi", (r) => {
    state.commits.push(r.request().postData() ?? "");
    seen?.imports.splice(0, seen.imports.length, { id: "imp-1", source: "electrafi", started_at: "2025-07-01T12:00:00Z", rows: 40, drives: 12, charges: 4, first: PREVIEW.first, last: PREVIEW.last });
    const nd = [
      { event: "start", files: 6 },
      { event: "file_done", index: 0, result: { File: "drives-01.csv", Drives: 12, Charges: 4 } },
      { event: "done", files: [{ Drives: 12, Charges: 4 }], error: "" },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n";
    return r.fulfill({ status: 200, contentType: "application/x-ndjson", body: nd });
  });
  return state;
}

// The whole page as one tall screen: the header stays at the top and the tab bar at the bottom, not across the middle of a stitched shot.
async function wholePage(page: Page, file: string) {
  const view = page.viewportSize()!;
  await page.setViewportSize({ width: view.width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
  await page.evaluate(() => window.scrollTo(0, 0));
  // No colour still on its way: a picture taken mid-change shows a screen nobody sees.
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  await page.screenshot({ path: file, animations: "disabled" });
  await page.setViewportSize(view);
}

for (const [w, theme] of [[390, "dark"], [390, "light"], [1280, "dark"]] as const) {
  test(`electrafi: picker, preview, done · ${w}px · ${theme} @webkit`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: w === 390 ? 844 : 900 }, deviceScaleFactor: w === 390 ? 3 : 2, isMobile: w === 390, hasTouch: w === 390, colorScheme: theme });
    const page = await ctx.newPage();
    // A device that has shown the app before, as anyone on Settings has: theme-init.js then applies the theme before the first paint.
    await page.addInitScript(([t]) => {
      localStorage.setItem("rivolt.theme", t);
      localStorage.setItem("rivolt.money_tab_enabled", "1");
    }, [theme]);
    const server = await setup(page);
    const state = await electrafiRoutes(page, server);
    await page.goto("/settings?tab=data#import");
    const card = page.locator("[data-history-import]");
    await expect(card.getByLabel("ElectraFi", { exact: true })).toBeChecked();
    await wholePage(page, path.join(SHOTS, `electrafi-picker-${w}-${theme}.png`));
    await expect(page.getByText("Import ElectraFi CSV")).toHaveCount(0);
    await card.getByRole("button", { name: "Continue" }).click();
    await expect(card.getByText("Export from ElectraFi")).toBeVisible();
    await card.locator('input[type="file"]').setInputFiles(EF_FILES);
    await expect(card.getByLabel("Battery pack size, kWh")).toBeHidden();
    await card.getByRole("button", { name: "Check file" }).click();
    await expect(card.getByText("12 drives and 4 charges will be added")).toBeVisible();
    await expect(card.getByText("2 skipped: rows that could not be read")).toBeVisible();
    await expect(card.getByText("See drives-02.csv, lines 118, 2041.", { exact: false })).toBeVisible();
    await expect(card.getByText("read as Pacific Time.", { exact: false })).toBeVisible();
    expect(state.commits).toEqual([]);
    await wholePage(page, path.join(SHOTS, `electrafi-preview-${w}-${theme}.png`));
    const ax = await new AxeBuilder({ page }).include("#import-history").withTags(["wcag2a", "wcag2aa"]).analyze();
    expect(ax.violations.map((v) => v.id)).toEqual([]);
    await card.getByRole("button", { name: "Import", exact: true }).click();
    await expect(card.getByText("Added 12 drives, 4 charges.")).toBeVisible();
    expect(state.commits).toHaveLength(1);
    expect(state.commits[0]).toContain('filename="charges-03.csv"');
    expect(state.commits[0]).toMatch(/name="pack_kwh"\s+131/);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await wholePage(page, path.join(SHOTS, `electrafi-done-${w}-${theme}.png`));
    await ctx.close();
  });
}

test("history import off: the card is ElectraFi only, with a preview and no Undo", async ({ page }) => {
  await stubApi(page);
  await electrafiRoutes(page);
  await page.route("**/api/import/electrafi/preview", (r) => r.fulfill({ json: { ...EF_PREVIEW, already_imported: { id: "imp-1", at: "2025-07-01T12:00:00Z" } } }));
  await page.goto("/settings?tab=data#import");
  const card = page.locator("[data-history-import]");
  await expect(card.getByText("Export from ElectraFi")).toBeVisible();
  await expect(card.getByRole("radio")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Back" })).toHaveCount(0);
  await expect(page.locator("[data-imports-list]")).toHaveCount(0);
  await card.locator('input[type="file"]').setInputFiles(EF_FILES.slice(0, 1));
  await card.getByRole("button", { name: "Check file" }).click();
  await expect(card.getByText(/You already imported this file/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Undo that import" })).toHaveCount(0);
});

test("an ElectraFi file without a column is named, and nothing is imported", async ({ page }) => {
  await setup(page);
  await electrafiRoutes(page);
  await page.route("**/api/import/electrafi/preview", (r) => r.fulfill({ status: 422, json: { error: 'drives-01.csv has no "shift_state" column, so it is not an ElectraFi export we can read. Nothing was imported.', code: "unknown_columns" } }));
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles(EF_FILES.slice(0, 1));
  await card.getByRole("button", { name: "Check file" }).click();
  await expect(card.getByRole("alert")).toContainText('no "shift_state" column');
});

test("a file that needs a choice asks for it, then previews", async ({ page }) => {
  await setup(page);
  let n = 0;
  await page.route("**/api/import/preview", (r) => {
    n++;
    const sent = r.request().postData() ?? "";
    if (!sent.includes('name="distance_unit"')) return r.fulfill({ status: 422, json: { error: "no", code: "need_choice", need: ["distance_unit"] } });
    return r.fulfill({ json: PREVIEW });
  });
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("TezLab").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("a\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  await card.getByLabel("Distances in").selectOption("mi");
  await card.getByRole("button", { name: "Check file" }).click();
  await expect(card.getByText("12 drives and 4 charges will be added")).toBeVisible();
  expect(n).toBe(2);
});

test("undoing an already-imported file asks first", async ({ page }) => {
  const state = await setup(page);
  state.imports = [{ id: "imp-1", source: "tezlab", started_at: "2025-07-01T12:00:00Z", rows: 40, drives: 12, charges: 4, first: PREVIEW.first, last: PREVIEW.last }];
  await page.route("**/api/import/preview", (r) => r.fulfill({ json: { ...PREVIEW, already_imported: { id: "imp-1", at: "2025-07-01T12:00:00Z" } } }));
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("TezLab").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("a\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  await card.getByRole("button", { name: "Undo that import" }).click();
  await expect(card.getByText("This removes 12 drives and 4 charges.")).toBeVisible();
  expect(state.undone).toBe(false);
  await card.getByRole("button", { name: "Remove them" }).click();
  await expect.poll(() => state.undone).toBe(true);
});

test("a commit refused because another import is running says so and can be retried", async ({ page }) => {
  await setup(page);
  let n = 0;
  await page.route("**/api/import/commit", (r) => {
    n++;
    if (n === 1) return r.fulfill({ status: 429, headers: { "Retry-After": "10" }, json: { error: "busy", code: "in_progress" } });
    return r.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify({ type: "done", id: "imp-1", drives: 12, charges: 4, skipped: {} }) + "\n" });
  });
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("TezLab").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("a\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  await card.getByRole("button", { name: "Import", exact: true }).click();
  await expect(card.getByText(/Another import of yours is running/)).toBeVisible();
  await card.getByRole("button", { name: "Import", exact: true }).click();
  await expect(card.getByText("Added 12 drives, 4 charges.")).toBeVisible();
});

async function toPreview(page: Page) {
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("TezLab").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "x.csv", mimeType: "text/csv", buffer: Buffer.from("a\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  return card;
}

test("a gateway timeout on commit does not claim a plain failure", async ({ page }) => {
  await setup(page);
  await page.route("**/api/import/commit", (r) => r.fulfill({ status: 524, contentType: "text/html", body: "<html>timeout</html>" }));
  const card = await toPreview(page);
  await card.getByRole("button", { name: "Import", exact: true }).click();
  await expect(card.getByText(/cannot tell whether the import went through/)).toBeVisible();
  await expect(card.getByText("Something went wrong")).toHaveCount(0);
});

test("a commit stream that ends after its first line keeps the import id and checks Imports", async ({ page }) => {
  const state = await setup(page);
  state.imports = [{ id: "imp-1", source: "tezlab", started_at: "2025-07-01T12:00:00Z", rows: 40, drives: 7, charges: 2, first: PREVIEW.first, last: PREVIEW.last }];
  await page.route("**/api/import/commit", (r) =>
    r.fulfill({ status: 200, contentType: "application/x-ndjson", body: JSON.stringify({ type: "start", id: "imp-1" }) + "\n" }),
  );
  const card = await toPreview(page);
  await card.getByRole("button", { name: "Import", exact: true }).click();
  await expect(card.getByText(/7 drives and 2 charges were saved so far/)).toBeVisible();
});

test("a connection that drops on commit is the stopped path", async ({ page }) => {
  await setup(page);
  await page.route("**/api/import/commit", (r) => r.abort("connectionreset"));
  const card = await toPreview(page);
  await card.getByRole("button", { name: "Import", exact: true }).click();
  await expect(card.getByText(/cannot tell whether the import went through/)).toBeVisible();
});

test("a failed undo says so inside the confirmation", async ({ page }) => {
  const state = await setup(page);
  state.imports = [{ id: "imp-1", source: "tezlab", started_at: "2025-07-01T12:00:00Z", rows: 40, drives: 12, charges: 4, first: PREVIEW.first, last: PREVIEW.last }];
  await page.route("**/api/import/preview", (r) => r.fulfill({ json: { ...PREVIEW, already_imported: { id: "imp-1", at: "2025-07-01T12:00:00Z" } } }));
  await page.route("**/api/imports/imp-1/undo", (r) => r.fulfill({ status: 500, json: { error: "boom" } }));
  const card = await toPreview(page);
  await card.getByRole("button", { name: "Undo that import" }).click();
  await card.getByRole("button", { name: "Remove them" }).click();
  await expect(card.getByRole("alertdialog").getByRole("alert")).toContainText("Something went wrong");
});

// A CSV of the user's own: the first check asks which column is which, the second previews with those picks.
test("own CSV file · pick the columns · 390px", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await ctx.newPage();
  await setup(page);
  const bodies: string[] = [];
  await page.route("**/api/import/preview", (r) => {
    const body = r.request().postData() ?? "";
    bodies.push(body);
    if (body.includes('name="columns"')) return r.fulfill({ json: { ...PREVIEW, source: "csv", new_charges: 0, assumptions: { tz: "" } } });
    return r.fulfill({ status: 422, json: { code: "need_columns", error: "Say which column is which.", columns: ["Left", "Arrived", "How far (km)"], examples: ["2026-03-02T08:14:00", "2026-03-02T08:40:00", "22.8 " + "long note ".repeat(6).slice(0, 55)], fields: [{ name: "start", required: true }, { name: "end", required: true }, { name: "distance", required: true }], suggested: {} } });
  });
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("Other tools (CSV, or a copy as ZIP)").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "mine.csv", mimeType: "text/csv", buffer: Buffer.from("Left,Arrived,How far (km)\n") });
  const check = card.getByRole("button", { name: "Check file" });
  await check.click();
  await expect(check).toBeDisabled();
  await card.getByLabel("Start time (needed)").selectOption({ label: "Left" });
  await card.getByLabel("End time (needed)").selectOption({ label: "Arrived" });
  await card.getByLabel("Distance (needed)").selectOption({ label: "How far (km)" });
  await expect(card.getByText("e.g. Mar 2, 8:14 AM")).toBeVisible();
  await expect(card.getByText(/^e\.g\. 22\.8 long note/)).toBeVisible();
  // A long example is cut, not allowed to widen the picker past the card.
  const edge = (await card.boundingBox())!;
  for (const box of await card.locator("[data-csv-columns] select").all()) {
    const b = (await box.boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(edge.x + edge.width);
  }
  await expect(card.getByText("Skip what your file doesn’t have.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Choose another file" })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS, "import-columns-390.png"), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)).toBe(false);
  const ax = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(ax.violations.map((v) => v.id)).toEqual([]);
  await check.click();
  await expect(card.getByText("12 drives will be added")).toBeVisible();
  await expect(card.getByText("Times in your file are read as")).toHaveCount(0);
  expect(bodies[1]).toContain('{"start":0,"end":1,"distance":2}');
  await ctx.close();
});

// An answer belongs to the file it was asked about: nothing can be changed while the check runs.
test("own CSV file · the file cannot change while a check runs", async ({ page }) => {
  await setup(page);
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  await page.route("**/api/import/preview", async (r) => {
    await held;
    await r.fulfill({ json: { ...PREVIEW, source: "csv" } });
  });
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("Other tools (CSV, or a copy as ZIP)").check();
  await card.getByRole("button", { name: "Continue" }).click();
  const input = card.locator('input[type="file"]');
  await input.setInputFiles({ name: "first.csv", mimeType: "text/csv", buffer: Buffer.from("a\n") });
  await card.getByRole("button", { name: "Check file" }).click();
  for (const name of ["Choose another file", "Back"]) await expect(card.getByRole("button", { name })).toBeDisabled();
  const dropped = await page.evaluateHandle(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(["a\n"], "second.csv", { type: "text/csv" }));
    return dt;
  });
  await card.getByText("first.csv").dispatchEvent("drop", { dataTransfer: dropped });
  await expect(card.getByText("first.csv")).toBeVisible();
  answer();
  await expect(card.getByText("12 drives and 4 charges will be added")).toBeVisible();
});

// A ZIP copy: the file inside is picked first, then its fields.
test("own ZIP copy · pick the file, then the columns · 390px", async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 900 } });
  const page = await ctx.newPage();
  await setup(page);
  const fields = [{ name: "start", required: true }, { name: "end", required: true }];
  await page.route("**/api/import/preview", (r) => {
    const body = r.request().postData() ?? "";
    if (body.includes('name="columns"')) return r.fulfill({ json: { ...PREVIEW, source: "csv" } });
    const picked = body.includes('name="entry"');
    return r.fulfill({ status: 422, json: { code: "need_columns", error: "x", entries: ["copy/charges.jsonl", "copy/drives.jsonl"], columns: picked ? ["began", "ended"] : [], fields: picked ? fields : [], suggested: picked ? { start: 0, end: 1 } : {} } });
  });
  await page.goto("/settings?tab=data#import-history");
  const card = page.locator("[data-history-import]");
  await card.getByLabel("Other tools (CSV, or a copy as ZIP)").check();
  await card.getByRole("button", { name: "Continue" }).click();
  await card.locator('input[type="file"]').setInputFiles({ name: "copy.zip", mimeType: "application/zip", buffer: Buffer.from("PK") });
  const check = card.getByRole("button", { name: "Check file" });
  await check.click();
  await expect(check).toBeDisabled();
  await card.getByLabel("File in the ZIP").selectOption("copy/drives.jsonl");
  await check.click();
  await expect(card.getByLabel("Start time (needed)")).toHaveValue("0");
  await expect(card.getByLabel("File in the ZIP")).toHaveValue("1");
  await page.screenshot({ path: path.join(SHOTS, "import-zip-390.png"), fullPage: true });
  await check.click();
  await expect(card.getByText("12 drives and 4 charges will be added")).toBeVisible();
  await ctx.close();
});
