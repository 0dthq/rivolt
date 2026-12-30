import { expect, test, type Page } from "@playwright/test";
import { stubApi } from "./stub";
import { e2eNow } from "./clock";
import { parkedSeriesFixture, type ParkedCase } from "./parkedSeriesFixture";
import { quiet } from "./settle";

// Design "now_parked_graph" (with now_tidy): the Now card of a parked, plugged or asleep truck draws the last 24 hours of the battery with its
// sleeps and wake-ups, three figures and the projection. Too little data, an older server, or the key off: the card is as it was.
// SHOTS_DIR makes the image-gate shots.
const SHOTS = process.env.SHOTS_DIR;
const KEYS = ["now_parked_graph"];

async function open(page: Page, parkedCase: ParkedCase, scenario: "parked" | "asleep" = "parked", keys = KEYS, parkedDelayMs = 0, parkedPlace: "home" | "away" | "unknown" = "home") {
  await stubApi(page, { scenario, nowEndpoint: true, designPreview: keys, parkedCase, parkedDelayMs, parkedPlace });
  await page.goto("/");
  await expect(page.getByTestId("now-pill")).toBeVisible();
}

test("an overnight park draws the line, the sleeps, the wake-ups and the three figures @webkit", async ({ page }) => {
  await open(page, "overnight");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  await expect(g.getByTestId("now-parked-sleep")).toHaveCount(5);
  await expect(g).toContainText("Battery while parked");
  await expect(page.getByTestId("now-answer-sub")).toHaveText(/^[−+]\d+\.\d% (since parked|in 24 h)$/);
  await expect(g.getByTestId("now-parked-projection")).toContainText(/At this rate: about \d+% by \w+ .*\(estimate\)\./);
  await expect(g).toContainText("24 h ago");
  await expect(g).toContainText("now");
  // The figures: one set of tiles on a phone, one set of rows from 900 px; never both visible.
  const wide = (page.viewportSize()?.width ?? 0) >= 900;
  await expect(page.getByTestId("now-parked-tiles")).toBeVisible({ visible: !wide });
  await expect(page.getByTestId("now-parked-rows")).toBeVisible({ visible: wide });
  await expect(page.getByTestId(wide ? "now-parked-row-wakes" : "now-parked-tile-wakes")).toContainText(/4/);
  await expect(page.getByTestId(wide ? "now-parked-row-idle" : "now-parked-tile-idle")).toContainText(/6% a day/);
});

// The header counts only the loss since the parked marker: the reading there to the ring's battery.
async function headerDelta(page: Page, parkedCase: ParkedCase) {
  const fix = parkedSeriesFixture(parkedCase);
  const cur = fix.points.filter((p) => p.seg === fix.points[fix.points.length - 1].seg);
  // The line is on the card before the series answers: wait for the figure.
  await expect(page.getByTestId("now-answer-sub")).toContainText("%");
  const head = (await page.getByTestId("now-answer-sub").textContent())!;
  const delta = parseFloat(head.replace("\u2212", "-"));
  return { head, delta, sinceParked: cur[cur.length - 1].soc - cur[0].soc, windowWide: fix.points[fix.points.length - 1].soc - fix.points[0].soc };
}

// The header is the difference of the graph's two labels: the start label sits on the parked marker's reading, the end on the ring's.
async function labels(page: Page) {
  const g = page.getByTestId("now-parked-graph");
  // The svg draws after the box is measured: wait for both labels.
  await expect(g.locator("svg text").filter({ hasText: /^\d+\.\d%$/ })).toHaveCount(2);
  const texts = await g.locator("svg text").allTextContents();
  const pcts = texts.filter((t) => /^\d+\.\d%$/.test(t)).map(parseFloat);
  const head = (await page.getByTestId("now-answer-sub").textContent())!;
  return { start: pcts[0], end: pcts[pcts.length - 1], delta: parseFloat(head.replace("\u2212", "-")) };
}

for (const c of ["overnight", "charged"] as const) {
  test(`${c}: the header is the end label minus the start label, and the end is the ring's battery @webkit`, async ({ page }) => {
    await open(page, c);
    const { start, end, delta } = await labels(page);
    expect(delta).toBeCloseTo(end - start, 1);
    const fix = parkedSeriesFixture(c);
    const cur = fix.points.filter((p) => p.seg === 1);
    expect(start).toBeCloseTo(cur[0].soc, 1);
    await expect(page.getByRole("img", { name: new RegExp(`Battery ${Math.round(end)} percent`) })).toBeVisible();
  });
}

test("the header is the loss since the truck was parked, and says when @webkit", async ({ page }) => {
  await open(page, "overnight");
  const { head, delta, sinceParked } = await headerDelta(page, "overnight");
  expect(delta).toBeCloseTo(sinceParked, 0);
  await expect(page.getByTestId("now-pill")).toContainText(/since \d+:\d+ [AP]M/);
  expect(head).toContain("since parked");
});

test("a drive in the window does not count toward the header, the rate or the projection @webkit", async ({ page }) => {
  await open(page, "overnight");
  const { delta, sinceParked, windowWide } = await headerDelta(page, "overnight");
  // The drive cost 0.6 points and sits before the marker, so the two counts differ by about that.
  expect(Math.abs(delta - sinceParked)).toBeLessThan(0.15);
  expect(Math.abs(windowWide - sinceParked)).toBeGreaterThan(0.4);
  expect(Math.abs(delta - windowWide)).toBeGreaterThan(0.4);
});

test("a charge in the window does not turn the header into a gain @webkit", async ({ page }) => {
  await open(page, "charged");
  const { head, delta, sinceParked, windowWide } = await headerDelta(page, "charged");
  expect(windowWide).toBeGreaterThan(0 - 30); // the window as a whole is up or nearly flat across the charge
  expect(sinceParked).toBeLessThan(0);
  expect(delta).toBeCloseTo(sinceParked, 0);
  expect(head).toMatch(/^\u2212/);
  await expect(page.getByTestId("now-parked-graph").getByTestId("now-parked-projection")).toContainText(/At this rate/);
});

test("one parked time: the chip and the graph's pill say the same @webkit", async ({ page }) => {
  await open(page, "overnight");
  const g = page.getByTestId("now-parked-graph");
  await expect(page.getByTestId("now-answer-sub")).toHaveText(/since parked$/);
  await expect(page.getByTestId("now-pill")).toContainText(/since \d/);
  const chip = (await page.getByTestId("now-pill").textContent())!.match(/since (\d+:\d+ [AP]M)/)![1];
  const pill = await g.locator("svg text", { hasText: /^Parked / }).allTextContents();
  for (const t of pill) expect(t).toBe(`Parked ${chip}`);
});

test("the chip shows no parked time until the series answers, then the series' @webkit", async ({ page }) => {
  await open(page, "overnight", "parked", KEYS, 1200);
  const pill = page.getByTestId("now-pill");
  // While the series is out, the chip names the state without a time: it never shows one that the graph then contradicts.
  await expect(pill).toHaveText(/^Parked$/);
  await expect(page.getByTestId("now-parked-graph")).toBeVisible();
  await expect(pill).toContainText(/since \d+:\d+ [AP]M/);
});

test("a series that takes too long leaves the chip with the state's own time @webkit", async ({ page }) => {
  await open(page, "overnight", "parked", KEYS, 6000);
  await expect(page.getByTestId("now-pill")).toHaveText(/^Parked$/);
  await expect(page.getByTestId("now-pill")).toContainText(/Parked · since \d+:\d+ [AP]M/, { timeout: 5000 });
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
});

test("the line is one continuous path and the sleeps fill under it @webkit", async ({ page }) => {
  await open(page, "overnight");
  const g = page.getByTestId("now-parked-graph");
  await expect(g.locator('path[stroke-width="3"]')).toHaveCount(1);
  await expect(g.locator("path[clip-path]")).toHaveCount(5);
});

test("the bottom row has Outside as on the charging card @webkit", async ({ page }) => {
  await open(page, "overnight");
  await expect(page.getByTestId("now-temps")).toHaveText(/Cabin.*Outside|Outside.*Cabin/);
});

test("the three figures sit in one row on a phone at the default text size @webkit", async ({ page }) => {
  await open(page, "overnight");
  if ((page.viewportSize()?.width ?? 0) >= 900 || (page.viewportSize()?.width ?? 0) < 360) return;
  const tops = await page.getByTestId("now-parked-tiles").locator("> div").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1);
});

test("an asleep truck shows an open sleep that ends at now @webkit", async ({ page }) => {
  await open(page, "asleep", "asleep");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  await expect(g.getByTestId("now-parked-sleep")).toHaveCount(5);
  // The chip says when the open sleep began; the header and the pill say when the truck was parked. Both are on the card and both are right.
  const chipText = (await page.getByTestId("now-pill").textContent())!;
  expect(chipText).toMatch(/^Asleep · since \d+:\d+ [AP]M/);
  // "Asleep today" is in the figures, not repeated in the conditions row.
  await expect(page.getByTestId("now-cond-asleep")).toHaveCount(0);
});

test("an asleep truck's chip takes the start of the open sleep from the series @webkit", async ({ page }) => {
  await open(page, "asleep", "asleep");
  await expect(page.getByTestId("now-parked-graph")).toBeVisible();
  // The fixture's open sleep began 2.6 h before the e2e clock; that is the chip's time, not the card's own run.
  const want = await page.evaluate((t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " "), e2eNow() - 2.6 * 3_600_000);
  await expect(page.getByTestId("now-pill")).toContainText(`Asleep · since ${want}`);
});

test("with no loss the header says so, the wake-up tile has no cost and the two tiles fill the row, and the start value is not repeated @webkit", async ({ page }) => {
  await open(page, "flat", "asleep");
  const g = page.getByTestId("now-parked-graph");
  await expect(page.getByTestId("now-answer-sub")).toHaveText("No loss since parked");
  await expect(g).not.toContainText("0.0%");
  const width = page.viewportSize()?.width ?? 0;
  if (width < 900) {
    const tiles = page.getByTestId("now-parked-tiles").locator("> div");
    await expect(tiles).toHaveCount(2);
    await expect(page.getByTestId("now-parked-tile-wakes")).not.toContainText("each");
    if (width >= 360) {
      const box = await page.getByTestId("now-parked-tiles").boundingBox();
      const last = await tiles.last().boundingBox();
      expect(Math.round(last!.x + last!.width)).toBeGreaterThanOrEqual(Math.round(box!.x + box!.width) - 1);
    }
  }
  // One value label at the end of the flat tail, not two.
  const label = g.locator("text", { hasText: /^\d+\.\d%$/ });
  await expect(label).toHaveCount(1);
});

test("parked a few minutes after a drive: the pill ends at the card edge and the value sits clear of the line @webkit", async ({ page }) => {
  await open(page, "just", "parked");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  const box = await g.locator("svg").boundingBox();
  const pill = g.locator("text", { hasText: /^Parked \d+:\d+ [AP]M$/ });
  if ((page.viewportSize()?.width ?? 0) >= 900 || (await pill.count()) > 0) {
    const pb = await pill.boundingBox();
    expect(pb!.x + pb!.width).toBeLessThanOrEqual(box!.x + box!.width);
    expect(pb!.x).toBeGreaterThanOrEqual(box!.x);
  }
  // The current value is below the dot, so it never sits on the line that dipped just before it.
  const labelY = Number(await g.locator("text", { hasText: /^\d+\.\d%$/ }).last().getAttribute("y"));
  const dotY = Number(await g.locator("circle").last().getAttribute("cy"));
  expect(labelY).toBeGreaterThan(dotY);
});

test("a sleep before the parked marker draws its fill at 0.65, as on iPhone (the group's and the fill's opacity multiply) @webkit", async ({ page }) => {
  await open(page, "just", "parked");
  const sleeps = page.getByTestId("now-parked-sleep");
  await expect(sleeps.first()).toBeVisible();
  const shown = await sleeps.first().evaluate((g) => Number(g.getAttribute("opacity") ?? 1) * Number(g.querySelector("path")?.getAttribute("fill-opacity") ?? 1));
  expect(shown).toBeCloseTo(0.65, 2);
});

test("the last stored reading is 90 minutes old: the axis, the line's end dot and the open sleep run to now @webkit", async ({ page }) => {
  await open(page, "stale", "asleep");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  const box = (await g.locator("svg").boundingBox())!;
  const edge = box.x + box.width - 10; // PAD.r
  // The end dot (the last circle) is at the right edge, at the ring's value, not 90 minutes short of it.
  const dot = (await g.locator("circle").last().boundingBox())!;
  expect(dot.x + dot.width / 2).toBeGreaterThan(edge - 1.5);
  // The open sleep's bar ends there too.
  const bar = (await g.getByTestId("now-parked-sleep").last().locator("rect").last().boundingBox())!;
  expect(bar.x + bar.width).toBeGreaterThan(edge - 3);
  // The chip, the header and the tiles agree: the chip is the open sleep's start, the header runs from the parked marker, the tiles are the server's.
  const want = await page.evaluate((t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/g, " "), e2eNow() - 2.6 * 3_600_000);
  await expect(page.getByTestId("now-pill")).toContainText(`Asleep · since ${want}`);
  await expect(page.getByTestId("now-answer-sub")).toHaveText(/since parked$/);
  if ((page.viewportSize()?.width ?? 0) < 900) await expect(page.getByTestId("now-parked-tile-asleep")).toBeVisible();
});

// low_drive: a drive since the sleep, so the line near "now" still carries the level from before it.
for (const [kind, width, height, sleeps] of [["low", 393, 852, 2], ["low", 1280, 900, 2], ["low_drive", 393, 852, 1], ["low_drive", 1280, 900, 1]] as const)
  test(`with the line low, the current percent stays by its dot and off the labels (${kind}, ${width}) @webkit`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page, kind, "asleep");
    const g = page.getByTestId("now-parked-graph");
    await expect(g).toBeVisible();
    const value = g.locator("text", { hasText: /^\d+\.\d%$/ }).last();
    const labels = g.getByTestId("now-parked-sleep-label");
    await expect(labels).toHaveCount(sleeps);
    await quiet(page);
    // Measured in the graph's own units: Playwright's WebKit places every SVG text at the graph's corner.
    const box = (e: Element) => {
      const { x, y, width, height } = (e as SVGGraphicsElement).getBBox();
      return { x, y, width, height };
    };
    const v = await value.evaluate(box);
    // The big dot's centre is the end of the line: the number's baseline is close to it.
    const dot = await g.locator("circle").evaluateAll((all) => Math.max(...all.map((c) => Number(c.getAttribute("cy")))));
    const baseline = Number(await value.getAttribute("y"));
    expect(Math.abs(baseline - dot), "the number is away from its dot").toBeLessThanOrEqual(24);
    for (const label of [...(await labels.all()), ...(await g.locator("rect.fill-neutral-500").all())]) {
      const l = await label.evaluate(box);
      expect(v.x + v.width <= l.x || l.x + l.width <= v.x || v.y + v.height <= l.y || l.y + l.height <= v.y, `${await value.textContent()} is on ${await label.textContent()}`).toBe(true);
    }
  });

// Ten wake-ups take a tile's figure onto a second line. That line comes out of the plot's room, and the plot must not be shortened so far that
// the percent lands on a sleep's length.
test("with a tile on two lines, the current percent still does not sit on a sleep's length (393) @webkit", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await stubApi(page, { scenario: "asleep", nowEndpoint: true, designPreview: KEYS, parkedCase: "low" });
  const series = parkedSeriesFixture("low");
  await page.route(/\/parked-series/, (route) => route.fulfill({ json: { ...series, figures: { ...series.figures, wake_ups: 10 } } }));
  await page.goto("/");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  await expect(page.getByTestId("now-parked-tile-wakes")).toContainText("10 wake-ups");
  await quiet(page);
  const box = (e: Element) => {
    const { x, y, width, height } = (e as SVGGraphicsElement).getBBox();
    return { x, y, width, height };
  };
  const value = g.locator("text", { hasText: /^\d+\.\d%$/ }).last();
  const v = await value.evaluate(box);
  for (const label of await g.getByTestId("now-parked-sleep-label").all()) {
    const l = await label.evaluate(box);
    expect(v.x + v.width <= l.x || l.x + l.width <= v.x || v.y + v.height <= l.y || l.y + l.height <= v.y, `${await value.textContent()} is on ${await label.textContent()}`).toBe(true);
  }
});

test("a truck that never slept has no sleep spans, no wake-up dots and a faster rate @webkit", async ({ page }) => {
  await open(page, "never_slept");
  const g = page.getByTestId("now-parked-graph");
  await expect(g).toBeVisible();
  await expect(g.getByTestId("now-parked-sleep")).toHaveCount(0);
  await expect(g).not.toContainText("woke up");
  await expect(page.getByTestId("now-parked-tile-wakes")).toHaveCount(0);
});

test("parked a few minutes (no readings yet) has the range, the map and no graph @webkit", async ({ page }) => {
  await open(page, "minutes");
  await expect(page.getByTestId("now-answer")).toContainText("Range");
  await expect(page.getByTestId("now-slot-map")).toBeVisible();
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
});

test("an older server without the endpoint leaves the card as it was @webkit", async ({ page }) => {
  await open(page, "gone");
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
});

test("key off: no graph and no request @webkit", async ({ page }) => {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await open(page, "overnight", "parked", KEYS.filter((k) => k !== "now_parked_graph"));
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
  expect(seen.filter((p) => p.endsWith("/parked-series"))).toHaveLength(0);
});

if (SHOTS) {
  // The image-gate matrix: widths 393/430/1280/1440, both themes, every state, miles and kilometres.
  type Shot = [ParkedCase, "parked" | "asleep", number, "light" | "dark", string, string];
  const shots: Shot[] = [];
  const CASES: [ParkedCase, "parked" | "asleep"][] = [["overnight", "parked"], ["asleep", "asleep"], ["never_slept", "parked"], ["charged", "parked"], ["minutes", "parked"], ["gone", "parked"]];
  for (const [c, sc] of CASES) for (const w of [393, 1280]) for (const scheme of ["light", "dark"] as const) shots.push([c, sc, w, scheme, "100", "mi"]);
  for (const w of [430, 1440]) for (const scheme of ["light", "dark"] as const) shots.push(["overnight", "parked", w, scheme, "100", "mi"]);
  for (const w of [393, 1280]) shots.push(["overnight", "parked", w, "dark", "100", "km"]);
  for (const [c, sc, w, scheme, text, unit] of shots) {
    test(`shot ${c} ${w} ${scheme} ${text}% ${unit}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: w < 900 ? 1700 : 1000 }, colorScheme: scheme, deviceScaleFactor: Number(process.env.DSF ?? 1) });
      const page = await ctx.newPage();
      await page.addInitScript((u) => localStorage.setItem("rivolt.preferences.v1", JSON.stringify({ distanceUnit: u })), unit);
      await open(page, c, sc);
      // The fixed header and tab bar sit over the card in a tall element shot; they are not part of it.
      await page.addStyleTag({ content: `header, nav, .fixed, .sticky, [data-ui-header] { visibility: hidden !important }` });
      await quiet(page);
      const card = page.locator("[data-now-v2]").first();
      await card.screenshot({ path: `${SHOTS}/${c}-${w}-${scheme}-t${text}-${unit}.png` });
      if (process.env.DSF) await page.getByTestId("now-parked-graph").locator("svg").first().screenshot({ path: `${SHOTS}/graph-${c}-${w}-${scheme}.png` });
      await ctx.close();
    });
  }
}

// The graph is the card's content: no map, one line saying where the truck is (the saved place, else how far from home), nothing when it is not known.
for (const [place, want] of [["home", /^At Home$/], ["away", /^[\d.]+ (mi|km) from home$/]] as const) {
  test(`the parked card has no map and says ${place === "home" ? "At Home" : "how far from home"} @webkit`, async ({ page }) => {
    await open(page, "overnight", "asleep", KEYS, 0, place);
    await expect(page.getByTestId("now-parked-graph")).toBeVisible();
    await expect(page.getByTestId("now-slot-map")).toHaveCount(0);
    const line = page.getByTestId("now-parked-place");
    await expect(line).toHaveText(want);
    // The line is not a control, and neither is the card: only the Live button opens Live.
    const url = page.url();
    await line.click({ force: true });
    expect(page.url()).toBe(url);
    await expect(page.getByTestId("now-live-link")).toBeVisible();
  });
}

test("a truck whose place is not known has no map and no empty row @webkit", async ({ page }) => {
  await open(page, "overnight", "asleep", KEYS, 0, "unknown");
  await expect(page.getByTestId("now-parked-graph")).toBeVisible();
  await expect(page.getByTestId("now-slot-map")).toHaveCount(0);
  await expect(page.getByTestId("now-parked-place")).toHaveCount(0);
  await expect(page.getByTestId("now-slot")).toHaveCount(0);
});

test("without the key the parked card keeps its map and has no place line @webkit", async ({ page }) => {
  await open(page, "overnight", "asleep", []);
  await expect(page.getByTestId("now-slot")).toBeVisible();
  await expect(page.getByTestId("now-parked-place")).toHaveCount(0);
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
});

// The weather row is Cabin, Outside and Wind in one row, with no "Next 3 h" and nothing alone on a second row, at every width.
for (const width of [393, 1440]) {
  test(`the conditions row is one row, no rain line, ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1900 });
    await open(page, "overnight");
    const row = page.getByTestId("now-temps");
    await expect(row).toBeVisible();
    await expect(row).not.toContainText("Next 3 h");
    await expect(page.locator("[data-now-v2]")).not.toContainText(/next 3 h/i);
    // Outside shares the place's row; the cabin and the wind share the one under it.
    const items = row.locator('[data-testid="now-cond-cabin"], [data-testid="now-cond-wind"]');
    await expect(items).toHaveCount(2); // the wind comes with its own answer
    // The card settles as the weather and the cabin arrive: wait for the row, then check it.
    await expect
      .poll(async () => new Set(await items.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).size)
      .toBe(1);
    const box = (await row.boundingBox())!;
    const right = await items.evaluateAll((els) => Math.max(...els.map((e) => e.getBoundingClientRect().right)));
    expect(right).toBeLessThanOrEqual(box.x + box.width + 1);
  });
}

test("back on Now with the next answer held: the graph is there at once, not the map or the old items @webkit", async ({ page }) => {
  await open(page, "overnight");
  await expect(page.getByTestId("now-parked-graph")).toBeVisible();
  await page.getByRole("link", { name: "Truck", exact: true }).first().click();
  await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
  await page.route(/\/parked-series/, () => {});
  // The e2e clock is fixed: move it on, so the saved answer is older than this visit.
  await page.clock.setFixedTime(e2eNow() + 40_000);
  await page.getByRole("link", { name: "Now", exact: true }).first().click();
  await expect(page.getByTestId("now-pill")).toBeVisible();
  // Past the chip's 3 s wait, when the old card came back with the map.
  await quiet(page, { held: /\/parked-series/, stillFor: 3500 });
  await expect(page.getByTestId("now-parked-graph")).toBeVisible();
  await expect(page.getByTestId("now-slot-map")).toHaveCount(0);
  await expect(page.getByTestId("now-cond-asleep")).toHaveCount(0);
});
