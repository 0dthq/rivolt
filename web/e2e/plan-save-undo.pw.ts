import { expect, test, type Page } from "@playwright/test";
import { DEMO_PLAN, stubApi } from "./stub";

// An update of a saved trip can be undone, an earlier version brought back, and a trip changed elsewhere is not overwritten. The stub keeps
// versions as the server does (internal/trips/versions.go, tested there against Postgres).
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
const DENVER = pt("Denver", 39.74, -104.99), CHICAGO = pt("Chicago", 41.88, -87.63), OMAHA = pt("Omaha", 41.26, -95.94);
const T = "2026-10-17T15:00:00Z";
const inputs = (a: J, b: J, x: J = {}) => ({ origin: a, destination: b, extra_stops: [], overnight_flags: [], departure_at: "", ...x });

async function open(page: Page, o: { versions?: J[]; plan?: boolean; width?: number } = {}) {
  await page.setViewportSize({ width: o.width ?? 1280, height: 900 });
  let n = 1;
  const db = { trip: { id: "st-a", name: "Way back", created_at: T, updated_at: T, version: "v1", inputs: inputs(DENVER, CHICAGO), ...(o.plan === false ? {} : { plan: { ...DEMO_PLAN, made_for: "old" } }) } as J, others: [] as J[], versions: o.versions ?? ([] as J[]), saves: [] as J[], restores: [] as J[], loseAnswer: false, fail: false, hold: undefined as Promise<void> | undefined };
  const put = (now: J) => {
    const was = db.trip;
    db.versions.unshift({ id: `old-${n}`, name: was.name, inputs: was.inputs, saved_at: was.updated_at, replaced_at: T, trip: was });
    db.trip = { ...was, plan: undefined, ...now, id: "st-a", version: `v${++n}` };
    return { ...db.trip, previous_id: db.versions[0].id };
  };
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as J).points.map(() => "America/Chicago") } }));
  await page.route("**/api/trips/plan", (r) => r.fulfill({ json: { ...DEMO_PLAN, made_for: "new" } }));
  await page.route(/\/api\/trips\/saved(\/|$)/, async (r) => {
    const path = new URL(r.request().url()).pathname;
    const m = r.request().method();
    const body = m === "GET" ? {} : (r.request().postDataJSON() as J);
    if (path.endsWith("/versions")) return r.fulfill({ json: db.versions.map((v) => ({ ...v, trip: undefined })) });
    if (m === "GET") return r.fulfill({ json: [db.trip, ...db.others].filter(Boolean) });
    if (m === "DELETE") {
      db.trip = null as unknown as J;
      return r.fulfill({ status: 204 });
    }
    if (path.endsWith("/restore")) {
      db.restores.push(body);
      if (db.fail) return r.fulfill({ status: 500, json: { error: "could not save the trip" } });
      if (body.version !== db.trip.version) return r.fulfill({ status: 409, json: { error: "x", class: "changed", trip: db.trip } });
      const v = db.versions.splice(db.versions.findIndex((x) => x.id === body.id), 1)[0];
      const answer = put({ plan: undefined, ...(v.trip ?? { name: v.name, inputs: v.inputs, plan: DEMO_PLAN }) });
      if (db.loseAnswer) return r.abort();
      return r.fulfill({ json: answer });
    }
    db.saves.push({ method: m, ...body });
    await db.hold;
    if (m === "POST") {
      db.others.push({ id: "st-new", created_at: T, updated_at: T, version: "n1", ...body });
      return r.fulfill({ status: 201, json: db.others[0] });
    }
    if (body.version && body.version !== db.trip.version) return r.fulfill({ status: 409, json: { error: "x", class: "changed", trip: db.trip } });
    return r.fulfill({ json: put({ name: body.name, inputs: body.inputs, plan: body.plan }) });
  });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name: /^Way back/ }).click();
  await expect(page.getByRole("tab", { name: "Planner" })).toHaveAttribute("aria-selected", "true");
  return { db, put };
}
const bar = (page: Page) => page.locator("[data-save-trip]");
const way = (page: Page) => page.locator("[data-plan-edit]");
const swap = async (page: Page) => {
  const b = page.getByRole("button", { name: /swap/i });
  await expect(async () => {
    if (await b.isHidden()) await way(page).click({ timeout: 1000 });
    await expect(b).toBeVisible({ timeout: 1000 });
  }).toPass();
  await b.click();
};
const update = async (page: Page) => {
  await page.getByRole("button", { name: "Update saved trip" }).click();
  await bar(page).getByRole("button", { name: "Update" }).click();
};

test("Undo brings back what the update replaced, and the replaced one can come back too · @webkit", async ({ page }) => {
  const { db } = await open(page);
  await expect(page.locator("[data-earlier-versions]")).toHaveCount(0);
  await swap(page);
  await update(page);
  await expect(bar(page)).toContainText("Saved as “Way back”.");
  expect(db.saves[0]).toMatchObject({ version: "v1", inputs: { origin: { label: "Chicago" } } });
  await bar(page).getByRole("button", { name: "Undo" }).click();
  await expect(bar(page)).toContainText("The earlier version of “Way back” is back.");
  expect(db.restores).toEqual([{ id: "old-1", version: "v2" }]);
  expect(db.trip).toMatchObject({ inputs: { origin: { label: "Denver" } }, plan: { made_for: "old" } });
  await expect(bar(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(way(page)).toContainText(/Denver.*Chicago/);
  // What Undo replaced is an earlier version now.
  await bar(page).getByText("Earlier versions (1)").click();
  await expect(page.locator("[data-earlier-versions]")).toContainText("Chicago → Denver");
  await bar(page).getByRole("button", { name: /^Bring back/ }).click();
  await expect(way(page)).toContainText(/Chicago.*Denver/);
  // The next update is made from the version that came back.
  await update(page);
  await expect(bar(page)).toContainText("Saved as");
  expect(db.saves[1].version).toBe("v4");
});

test("Undo is gone once the trip is changed again · desktop", async ({ page }) => {
  await open(page);
  await swap(page);
  await update(page);
  await expect(bar(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await swap(page);
  await expect(bar(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
  await expect(bar(page).getByText("Earlier versions (1)")).toBeVisible();
});

for (const width of [393, 1280])
  test(`a trip changed elsewhere is not overwritten: open it, or save a new one · ${width === 393 ? "iphone" : "desktop"}`, async ({ page }) => {
    const { db, put } = await open(page, { width });
    put({ name: "Way back", inputs: inputs(OMAHA, CHICAGO), plan: DEMO_PLAN }); // on another device
    if (width === 393) {
      const sheet = page.locator("[data-plan-sheet]");
      await expect(async () => {
        if ((await sheet.getAttribute("data-snap")) !== "full") await page.locator("[data-plan-sheet-handle]").press("ArrowUp");
        await expect(sheet).toHaveAttribute("data-snap", "full", { timeout: 500 });
      }).toPass();
    }
    await update(page);
    const note = bar(page).locator("[data-trip-changed]");
    await expect(note).toContainText("“Way back” was changed on another page or device since you opened it, so your changes weren't saved.");
    expect(db.trip.inputs.origin.label).toBe("Omaha");
    await note.getByRole("button", { name: "Save as a new trip" }).click();
    await expect(bar(page)).toContainText("Saved as “Way back (2)”.");
    expect(db.saves[1]).toMatchObject({ method: "POST", name: "Way back (2)", inputs: { origin: { label: "Denver" } }, plan: { made_for: "old" } });
    expect(db.saves[1].version).toBeUndefined();
    expect(db.trip.inputs.origin.label).toBe("Omaha");
  });

test("a trip changed elsewhere can be opened as it is stored, from Saved as well · desktop", async ({ page }) => {
  const { db, put } = await open(page);
  put({ name: "Way back", inputs: inputs(OMAHA, CHICAGO), plan: DEMO_PLAN });
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page.getByRole("button", { name: "Open the saved version" }).locator("visible=true").click();
  await expect(way(page)).toContainText(/Omaha.*Chicago/);
  await expect(page.locator("[data-trip-changed]")).toHaveCount(0);
  await update(page);
  await expect(bar(page)).toContainText("Saved as");
  expect(db.saves.map((s) => s.version)).toEqual(["v1", "v2"]);
});

for (const refused of [false, true])
  test(`another trip opened while a save is on its way: ${refused ? "its refusal does not offer to save this one" : "no Undo on this one"} · desktop · @webkit`, async ({ page }) => {
    const { db, put } = await open(page);
    db.others.push({ id: "st-b", name: "Bravo", created_at: T, updated_at: T, version: "b1", inputs: inputs(OMAHA, DENVER), plan: DEMO_PLAN });
    await page.reload();
    await page.getByRole("tab", { name: /^Saved/ }).click();
    await page.getByRole("button", { name: /^Way back/ }).click();
    if (refused) put({ name: "Way back", inputs: inputs(CHICAGO, OMAHA), plan: DEMO_PLAN });
    let go = () => {};
    db.hold = new Promise<void>((r) => (go = r));
    await update(page);
    await page.getByRole("tab", { name: /^Saved/ }).click();
    await page.getByRole("button", { name: /^Bravo/ }).click();
    await expect(way(page)).toContainText(/Omaha.*Denver/);
    go();
    await expect(bar(page)).toContainText(refused ? "“Way back” was changed on another page" : "“Way back” was saved.");
    await expect(bar(page).getByRole("button", { name: "Undo" })).toHaveCount(0);
    await expect(bar(page)).not.toContainText("Saved as");
    await expect(page.getByRole("button", { name: "Save as a new trip" })).toHaveCount(0);
    await expect(way(page)).toContainText(/Omaha.*Denver/);
  });

test("an Undo whose answer got lost is done when it is asked again · desktop", async ({ page }) => {
  const { db } = await open(page);
  await swap(page);
  await update(page);
  await expect(bar(page).getByText("Earlier versions (1)")).toBeVisible();
  db.loseAnswer = true;
  await bar(page).getByRole("button", { name: "Undo" }).click();
  await expect(bar(page).getByRole("alert")).toContainText("Couldn't bring the earlier version back");
  await bar(page).getByRole("button", { name: "Undo" }).click();
  await expect(bar(page)).toContainText("The earlier version of “Way back” is back.");
  await expect(way(page)).toContainText(/Denver.*Chicago/);
});

test("a trip stored without its plan offers its earlier versions, with places and days · iphone", async ({ page }) => {
  await open(page, { width: 393, plan: false, versions: [{ id: "old-0", name: "Before", inputs: inputs(DENVER, CHICAGO, { departure_local: "2026-10-19T08:00", departure_tz: "America/Denver", extra_stops: [OMAHA], overnight_flags: [true] }), plan: { meters: 1625440, charging_stops: 3 }, saved_at: T, replaced_at: T }] });
  const list = page.locator("[data-earlier-versions]");
  await expect(list.getByRole("button", { name: /^Bring back/ })).toBeHidden(); // folded away at first
  await page.getByText("Earlier versions (1)").click();
  await expect(list).toContainText("“Before” · Denver → Chicago · 2 days · overnight in Omaha");
  await expect(list).toContainText(/3 charging stops · 1010 mi · leaves Mon, Oct 19(,| at) 8:00\sAM/);
  await expect(list).toContainText(/Saved Oct 17/);
  await list.getByRole("button", { name: /^Bring back/ }).click();
  await expect(bar(page)).toContainText("The earlier version of “Before” is back.");
});

test("on the Saved tab too, an Undo says how it went, and goes with a deleted trip · iphone · @webkit", async ({ page }) => {
  const { db, put } = await open(page, { width: 393, plan: false });
  const saved = page.getByRole("tab", { name: /^Saved/ });
  const undo = page.getByRole("button", { name: "Undo" });
  const updateThere = async () => {
    await swap(page);
    await saved.click();
    await page.getByRole("button", { name: "Update", exact: true }).click();
    await expect(undo).toBeVisible();
  };
  await updateThere();
  db.fail = true;
  await undo.click();
  await expect(page.getByRole("alert")).toContainText("Couldn't bring the earlier version back");
  db.fail = false;
  await undo.click();
  await expect(page.getByText("The earlier version of “Way back” is back.")).toBeVisible();
  await expect(undo).toHaveCount(0);

  await page.getByRole("tab", { name: "Planner" }).click();
  await updateThere();
  put({ name: "Way back", inputs: inputs(OMAHA, CHICAGO) }); // on another device
  await undo.click();
  await expect(page.getByRole("alert")).toContainText("so nothing was brought back");
  await page.getByRole("button", { name: "Open the saved version" }).click();

  await updateThere();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "delete" }).click();
  await expect(page.getByText(/No saved trips yet/)).toBeVisible();
  await expect(undo).toHaveCount(0);
  await expect(page.getByText(/Saved as/)).toHaveCount(0);
});

test("a refused Bring back is not called done, and one that would drop changes asks first · desktop", async ({ page }) => {
  const { db, put } = await open(page, { versions: [{ id: "old-0", name: "Way back", inputs: inputs(DENVER, CHICAGO), plan: { meters: 1000, charging_stops: 9 }, saved_at: T, replaced_at: T }] });
  await page.getByText("Earlier versions (1)").click();
  const back = page.getByRole("button", { name: /^Bring back/ });
  await swap(page);
  const asked: string[] = [];
  page.once("dialog", (d) => (asked.push(d.message()), d.dismiss()));
  await back.click();
  expect(asked).toEqual(["Bring this version back? Your changes since the last save will be lost."]);
  expect(db.restores).toEqual([]);
  await swap(page);
  put({ name: "Way back", inputs: inputs(DENVER, CHICAGO), plan: DEMO_PLAN }); // the same places with another plan, on another device
  await back.click(); // no dialog: nothing is unsaved
  await expect(page.getByRole("alert")).toContainText("so nothing was brought back");
  await expect(page.getByText(/is back\./)).toHaveCount(0);
});

test("a name typed on the Saved tab stays through an Undo, and a cleared one is filled again on coming back", async ({ page }) => {
  const { db } = await open(page);
  await swap(page);
  await page.getByRole("tab", { name: /^Saved/ }).click();
  const field = page.getByPlaceholder(/Save current trip as|^Update /);
  await page.getByRole("button", { name: "Update", exact: true }).click();
  const undo = page.getByRole("button", { name: "Undo" }).locator("visible=true");
  await expect(undo).toBeVisible();
  // The name is typed while the Undo's answer is still on its way.
  let answer = () => {};
  const held = new Promise<void>((ok) => (answer = ok));
  await page.route("**/api/trips/saved/st-a/restore", async (r) => {
    await held;
    return r.fallback();
  });
  await undo.click();
  await field.fill("Aunt May");
  answer();
  await expect(page.getByText(/earlier version of .* is back/).locator("visible=true")).toBeVisible();
  expect(db.restores).toHaveLength(1);
  await expect(field).toHaveValue("Aunt May");
  await field.fill("");
  await page.getByRole("tab", { name: "Planner" }).click();
  await page.getByRole("tab", { name: /^Saved/ }).click();
  await expect(field).toHaveValue("Way back");
});
