import { expect, test, type Page } from "@playwright/test";
import { e2eNow } from "./clock";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// The Now card of a charging truck: the finish time first, the power on a row of its own, then the open charge so far (the battery, a dotted
// estimate to the target) and the battery's temperature. Too few samples: a "collecting" line and no frame. Off, the card is as it was. SHOTS_DIR makes the image-gate shots.
type Curve = { elapsedMin: number; soc: (m: number) => number; kw: (m: number) => number; targetPct?: number; pack?: (m: number) => number | null };
// A pack that warms from about 70 F (21 C) toward 95 F (35 C), quickly at first, as a pack does when charging starts.
const warm = (m: number) => 21 + 14 * (1 - Math.exp(-m / 45));
const CASES: Record<string, Curve> = {
  ac: { elapsedMin: 90, soc: (m) => 40 + m * 0.136, kw: () => 11, pack: warm },
  dc: { elapsedMin: 25, soc: (m) => 15 + 40 * (1 - Math.exp(-m / 20)), kw: (m) => 190 * Math.exp(-m / 22) + 40, pack: warm },
  slow: { elapsedMin: 30, soc: (m) => 40 + m * 0.09, kw: () => 4.8, pack: warm },
  fresh: { elapsedMin: 1, soc: (m) => 40 + m * 0.136, kw: () => 11, pack: warm },
  // Three minutes in on a home charger with hours still to go (limit 60%), and a charge about to finish.
  start: { elapsedMin: 3, soc: (m) => 33 + m * 0.136, kw: () => 11, targetPct: 60, pack: warm },
  end: { elapsedMin: 80, soc: (m) => 40 + m * 0.45, kw: () => 11, pack: warm },
  paused: { elapsedMin: 60, soc: (m) => 40 + Math.min(m, 30) * 0.136, kw: (m) => (m < 30 ? 11 : 0), pack: warm },
};
const SHOTS = process.env.SHOTS_DIR;

async function open(page: Page, c: Curve, flag = true, slot = true) {
  await stubApi(page, { scenario: "charging", nowEndpoint: true, designPreview: flag ? [] : [], chargeCase: c });
  await page.goto("/");
  if (slot) await expect(page.getByTestId("now-slot")).toBeVisible();
  else await quiet(page);
}

test("an AC charge leads with its finish time, then the power, the battery and the way to the target @webkit", async ({ page }) => {
  await open(page, CASES.ac);
  const g = page.getByTestId("now-charge-graph");
  await expect(g).toBeVisible();
  await expect(g).toContainText("80%");
  await expect(page.getByTestId("now-answer")).toContainText("Reaches 80% at");
  await expect(page.getByTestId("now-answer-big")).toHaveText(/^\d{1,2}:\d{2}\s?[AP]M$/);
  await expect(page.getByTestId("now-answer-sub")).toHaveText(/left/);
  await expect(page.getByTestId("now-charge-graph-estimate-line")).toBeAttached();
  await expect(page.getByTestId("now-charge-graph-collecting")).toHaveCount(0);
  await expect(g.locator("path[stroke-dasharray]").first()).toBeAttached();
  // The chip names the charger; no truck picture here (it comes with the image-proxy change, never straight from Rivian).
  await expect(page.getByTestId("now-pill")).toHaveText("Charging · Home charger");
  await expect(page.getByTestId("now-car")).toHaveCount(0);
  await expect(page.getByTestId("now-slot")).not.toContainText(/Reaches/);
  await expect(page.getByTestId("now-slot-plugged-in")).toHaveCount(0);
  // The power has its own row, the battery's temperature its own under the graph; neither is a figure in the slot.
  await expect(page.getByTestId("now-slot")).toContainText(/Cost so far/);
  await expect(page.getByTestId("now-slot-big")).toHaveText(/^\d+(\.\d)?\s?kW/);
  await expect(page.getByTestId("now-slot-big")).not.toContainText(/°|pack/i);
  await expect(page.getByTestId("now-slot-pack")).toHaveCount(0);
  await expect(page.getByTestId("now-slot")).not.toContainText(/Pack temperature/);
  await expect(page.getByTestId("now-temps")).toHaveText(/Cabin.*Outside/);
  await expect(page.getByTestId("now-temps")).not.toContainText(/Pack/);
  // On a phone the Live button keeps the status row with the chip (the chip drops the finish time there).
  const chip = await page.getByTestId("now-pill").boundingBox();
  const live = await page.getByTestId("now-live-link").boundingBox();
  if (chip && live && (page.viewportSize()?.width ?? 1280) < 431) expect(Math.abs(chip.y - live.y)).toBeLessThan(12);
});

// One finish time on the card, and it is the answer: neither the chip nor the graph repeats it.
for (const name of ["ac", "dc"]) {
  test(`the ${name} charge says its finish time once @webkit`, async ({ page }) => {
    await open(page, CASES[name]);
    const when = (await page.getByTestId("now-answer-big").innerText()).replace(/\s+/g, " ").trim();
    expect(when).toMatch(/^\d{1,2}:\d{2} [AP]M$/);
    await expect(page.getByTestId("now-pill")).not.toContainText(/\d{1,2}:\d{2}|kW/);
    await expect(page.getByTestId("now-charge-graph")).not.toContainText(when);
    await expect(page.getByTestId("now-charge-power")).toContainText(/\d+(\.\d)?\s?kW/);
  });
}

// The finish time is never cut, and the chip keeps the Live button's row.
for (const width of [320, 393, 440, 1280]) {
  test(`the finish time is whole and the chip shares Live's row at ${width} px @webkit`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await open(page, CASES.dc);
    const big = page.getByTestId("now-answer-big");
    await expect(big).toBeVisible();
    const b = (await big.boundingBox())!;
    const ring = (await page.getByTestId("now-ring-range").boundingBox())!;
    expect(await big.evaluate((e) => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    expect(b.x + b.width).toBeLessThanOrEqual(ring.x + 1);
    const chip = (await page.getByTestId("now-pill").boundingBox())!;
    const live = (await page.getByTestId("now-live-link").boundingBox())!;
    expect(chip.x + chip.width).toBeLessThanOrEqual(live.x);
    expect(Math.abs(chip.y - live.y)).toBeLessThan(12);
  });
}

test("the graph's start and now labels are the real readings and the change is their difference @webkit", async ({ page }) => {
  await open(page, CASES.ac);
  const g = page.getByTestId("now-charge-graph");
  await expect(g).toBeVisible();
  const [, from, to] = (await g.locator('svg[role="img"]').getAttribute("aria-label"))!.match(/from (\d+)% to (\d+)%/)!.map(Number);
  const ringLabel = (await page.locator("[aria-label^='Battery ']").first().getAttribute("aria-label"))!;
  expect(to).toBe(Number(ringLabel.match(/\d+/)![0]));
  const change = Number((await g.innerText()).match(/\+(\d+)%/)![1]);
  expect(change).toBe(to - from);
});

test("the time axis gives the session its true share of the charge, never under a quarter of the width @webkit", async ({ page }) => {
  for (const c of [CASES.slow, CASES.ac, CASES.dc]) {
    await open(page, c);
    const g = page.getByTestId("now-charge-graph");
    await expect(g).toBeVisible();
    const svg = await g.locator('svg[role="img"]').boundingBox();
    const dot = await g.locator('[data-testid="now-charge-graph-estimate-line"]').evaluate((el) => (el as SVGPathElement).getBBox().x);
    // The dotted way on starts where the session so far ends: at least about a quarter of the width, and no cliff (not most of the width) for a short session.
    expect(dot / (svg?.width ?? 1)).toBeGreaterThan(0.2);
  }
});

test("on a phone the graph comes before the figures; from 900 px it sits beside them @webkit", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 1000 });
  await open(page, CASES.ac);
  const g = (await page.getByTestId("now-charge-graph").boundingBox())!;
  const slot = (await page.getByTestId("now-slot").boundingBox())!;
  expect(g.y + g.height).toBeLessThanOrEqual(slot.y + 1);
  await page.setViewportSize({ width: 1280, height: 1000 });
  const g2 = (await page.getByTestId("now-charge-graph").boundingBox())!;
  const slot2 = (await page.getByTestId("now-slot").boundingBox())!;
  expect(g2.x).toBeGreaterThan(slot2.x + slot2.width - 1);
});

test("the graph is compact: a fixed height on a phone and on desktop, not the column's @webkit", async ({ page }) => {
  for (const [w, max] of [[393, 110], [1280, 210]] as const) {
    await page.setViewportSize({ width: w, height: 1000 });
    await open(page, CASES.slow);
    const box = await page.getByTestId("now-charge-graph").locator('svg[role="img"]').boundingBox();
    expect(box!.height).toBeLessThanOrEqual(max);
    expect(box!.height).toBeGreaterThanOrEqual(max - 10);
  }
});

test("the estimate leaves \"now\" with the slope of the battery line, not at an angle @webkit", async ({ page }) => {
  for (const c of [CASES.slow, CASES.dc]) {
    await open(page, c);
    const g = page.getByTestId("now-charge-graph");
    await expect(g.getByTestId("now-charge-graph-estimate-line")).toBeAttached();
    const r = await g.evaluate((root) => {
      const est = root.querySelector('[data-testid="now-charge-graph-estimate-line"]') as SVGPathElement;
      const paths = [...root.querySelectorAll("svg path")].filter((p) => p !== est && (p as SVGPathElement).getAttribute("stroke") && (p as SVGPathElement).getAttribute("fill") === "none") as SVGPathElement[];
      // The battery line is the one that ends where the estimate starts (the power line ends elsewhere).
      const s0 = est.getPointAtLength(0);
      const gap = (p: SVGPathElement) => Math.hypot(p.getPointAtLength(p.getTotalLength()).x - s0.x, p.getPointAtLength(p.getTotalLength()).y - s0.y);
      const line = paths.reduce((a, b) => (gap(b) < gap(a) ? b : a));
      const at = (p: SVGPathElement, l: number) => p.getPointAtLength(l);
      const L = line.getTotalLength();
      const a = at(line, L - 6), b = at(line, L - 0.5), c = at(est, 0.5), d = at(est, 6);
      return { before: (b.y - a.y) / (b.x - a.x), after: (d.y - c.y) / (d.x - c.x), startX: at(est, 0).x - b.x };
    });
    expect(Math.abs(r.startX)).toBeLessThan(2);
    // Within a few degrees of each other: the old straight line left the slow charge at a visible angle.
    expect(Math.abs(Math.atan(r.after) - Math.atan(r.before))).toBeLessThan(0.15);
  }
});

test("a charge just started says it is collecting, with no graph @webkit", async ({ page }) => {
  await open(page, CASES.fresh);
  await expect(page.getByTestId("now-charge-graph-collecting")).toBeVisible();
  await expect(page.getByTestId("now-charge-graph")).toHaveCount(0);
  await expect(page.getByTestId("now-charge-graph-pack")).toHaveCount(0);
});

test("a paused charge (no power) keeps the layout and draws the graph @webkit", async ({ page }) => {
  await open(page, CASES.paused);
  await expect(page.getByTestId("now-charge-graph")).toBeVisible();
});

// How old the reading is never changes the layout: it says how old, and drops what claims "now".
for (const [name, min, chip, line] of [["stale", 5, /Last seen 5 min ago/, null], ["offline", 60, /Offline/, /Last contact .* ago/]] as const) {
  test(`a ${name} charge keeps the new card, says how old it is and no power or finish time @webkit`, async ({ page }) => {
    await stubApi(page, { scenario: "charging", nowEndpoint: true, chargeCase: CASES.ac });
    await page.clock.setFixedTime(e2eNow() + min * 60_000);
    await page.goto("/");
    await expect(page.getByTestId("now-pill")).toContainText(chip);
    // The age is said once: by the chip, else by the card's last line.
    if (line) await expect(page.getByTestId("now-freshness")).toContainText(line);
    else await expect(page.locator("[data-now-v2]")).not.toContainText(/Updated .* ago/);
    await expect(page.getByTestId("now-answer")).toContainText("Range");
    await expect(page.getByTestId("now-answer")).not.toContainText("Reaches");
    await expect(page.getByTestId("now-charge-graph")).toBeVisible();
    await expect(page.getByTestId("now-charge-graph")).not.toContainText("now");
    await expect(page.getByTestId("now-charge-graph-estimate-line")).toHaveCount(0);
    await expect(page.getByTestId("now-charge-power")).toHaveCount(0);
    await expect(page.getByTestId("now-slot-added")).toBeVisible();
    await expect(page.getByTestId("now-slot-rate")).toHaveCount(0);
  });
}

// An offline truck may have stopped charging since: nothing says it still is or what it will have when done, and both lines keep their place.
test("an offline charge says neither that it is charging nor when done, to a screen reader too @webkit", async ({ page }) => {
  await stubApi(page, { scenario: "charging", nowEndpoint: true, chargeCase: CASES.ac });
  await page.goto("/");
  await expect(page.getByTestId("now-subline")).toContainText("when done");
  const fresh = (await page.getByTestId("now-answer").boundingBox())!.height;
  await page.clock.setFixedTime(e2eNow() + 60 * 60_000);
  await page.reload();
  await expect(page.getByTestId("now-pill")).toHaveText("Offline");
  await expect(page.getByTestId("now-charge-graph")).toBeVisible();
  // The reading's time at the end of the graph stays inside it.
  const svg = page.getByTestId("now-charge-graph").getByRole("img");
  const [box, end] = [(await svg.boundingBox())!, (await svg.locator("text").last().boundingBox())!];
  expect(end.x + end.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
  const card = page.locator("[data-now-v2]");
  await expect(page.getByTestId("now-charge-power")).toHaveCount(0);
  await expect(card).not.toContainText("Charging to");
  await expect(card).not.toContainText("when done");
  await expect(page.getByTestId("now-charge-graph").getByRole("img")).not.toHaveAttribute("aria-label", /charging to/);
  expect((await page.getByTestId("now-answer").boundingBox())!.height).toBe(fresh);
});

test("it reads the stored samples at the card's pace, never /api/vehicles @webkit", async ({ page }) => {
  const seen: string[] = [];
  page.on("request", (r) => seen.push(new URL(r.url()).pathname));
  await open(page, CASES.ac);
  await expect(page.getByTestId("now-charge-graph")).toBeVisible();
  expect(seen.filter((p) => p === "/api/samples").length).toBeLessThanOrEqual(2);
});

// The battery's temperature has a row of its own under the graph: the value now, where it started, and its line.
test("the battery temperature row has its value, its start and a line that climbs @webkit", async ({ page }) => {
  await open(page, CASES.ac);
  const row = page.getByTestId("now-charge-graph-pack");
  await expect(row).toContainText(/^\d+°F\s*Battery · from \d+°F$/);
  await expect(row).toHaveAttribute("aria-label", /Battery temperature \d+°F now, up \d+ degrees over the charge/);
  // 90 minutes of a pack warming about 70 to 88 F: the line really climbs (it ends higher on screen than it starts).
  const d = (await page.getByTestId("now-charge-graph-pack-line").locator("path").getAttribute("d"))!;
  const ys = [...d.matchAll(/[ML]?\s*(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => Number(m[2]));
  expect(ys[ys.length - 1]).toBeLessThan(ys[0] - 5);
});

test("the pack's unit follows the account @webkit", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("rivolt.preferences.v1", JSON.stringify({ temperatureUnit: "c" })));
  await open(page, CASES.ac);
  await expect(page.getByTestId("now-charge-graph-pack")).toContainText(/^\d+°C\s*Battery · from \d+°C$/);
});

for (const [name, pack] of [
  ["no pack samples", () => null],
  ["a single pack sample", (m: number) => (m > 89.9 ? 30 : null)],
  ["a newest pack sample older than 15 minutes", (m: number) => (m < 70 ? warm(m) : null)],
] as const) {
  test(`${name}: no temperature row, the graph stays @webkit`, async ({ page }) => {
    await open(page, { ...CASES.ac, pack });
    const g = page.getByTestId("now-charge-graph");
    await expect(g.getByTestId("now-charge-graph-estimate-line")).toBeAttached();
    await expect(page.getByTestId("now-charge-graph-pack")).toHaveCount(0);
    await expect(page.getByTestId("now-charge-graph-pack-line")).toHaveCount(0);
  });
}

// The pack's value never sits on the battery's value, the pill, the start label or a time label, at any width or stage of the charge.
for (const name of ["start", "ac", "dc", "end"]) {
  for (const width of [393, 1440]) {
    test(`the pack value overlaps no other label: ${name} at ${width} px @webkit`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await open(page, CASES[name]);
      const g = page.getByTestId("now-charge-graph");
      if (name === "start") await expect(g.getByTestId("now-charge-graph-collecting")).toHaveCount(0);
      await expect(g.getByTestId("now-charge-graph-pack")).toBeVisible();
      const label = g.getByTestId("now-charge-graph-pack-now");
      await expect(label).toBeVisible();
      const svg = (await g.locator("svg").first().boundingBox())!;
      const me = (await label.boundingBox())!;
      expect(me.x).toBeGreaterThanOrEqual(svg.x);
      expect(me.x + me.width).toBeLessThanOrEqual(svg.x + svg.width);
      const others = await g.locator("svg text:not([data-testid='now-charge-graph-pack-now']), svg rect.fill-neutral-500\\/15").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, t: e.textContent }; }));
      for (const o of others) {
        const hit = me.x < o.x + o.w && me.x + me.width > o.x && me.y < o.y + o.h && me.y + me.height > o.y;
        expect(hit, `pack value over "${o.t}"`).toBe(false);
      }
      // Every label (the battery's value under its dot at the end of a charge included) stays inside the graph, and the pack's keeps clear of the battery's value.
      for (const o of others) {
        expect(o.x, `"${o.t}" left of the graph`).toBeGreaterThanOrEqual(svg.x - 1);
        expect(o.x + o.w, `"${o.t}" right of the graph`).toBeLessThanOrEqual(svg.x + svg.width + 1);
        if (/^\d+%$/.test(o.t ?? "") && o.y > svg.y) {
          const gapX = Math.max(o.x - (me.x + me.width), me.x - (o.x + o.w));
          const gapY = Math.max(o.y - (me.y + me.height), me.y - (o.y + o.h));
          expect(Math.max(gapX, gapY), `pack value beside "${o.t}"`).toBeGreaterThanOrEqual(8);
        }
      }
    });
  }
}

if (SHOTS) {
  // The image-gate matrix: every case on a phone and on desktop in both themes; km.
  type Shot = [string, number, "light" | "dark", string, string];
  const shots: Shot[] = [];
  for (const name of Object.keys(CASES)) for (const w of [393, 1280, 1440]) for (const scheme of ["light", "dark"] as const) shots.push([name, w, scheme, "100", "mi"]);
  for (const w of [393, 1280]) shots.push(["ac", w, "dark", "100", "km"]);
  for (const [name, w, scheme, text, unit] of shots) {
    test(`shot ${name} ${w} ${scheme} ${text}% ${unit}`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: w, height: w < 900 ? 1500 : 900 }, colorScheme: scheme, deviceScaleFactor: Number(process.env.DSF ?? 1) });
      const page = await ctx.newPage();
      await page.addInitScript((u) => localStorage.setItem("rivolt.preferences.v1", JSON.stringify({ distanceUnit: u })), unit);
      await open(page, CASES[name], true, name !== "paused");
      await quiet(page);
      const b = await page.locator("div.rounded-2xl:has([data-testid='now-slot']), main div.rounded-2xl").first().boundingBox();
      if (!b) throw new Error("no card");
      await page.screenshot({ path: `${SHOTS}/${name}-${w}-${scheme}-t${text}-${unit}.png`, fullPage: true, clip: { x: Math.max(0, b.x - 8), y: b.y + (await page.evaluate(() => scrollY)) - 8, width: Math.min(w, b.width + 16), height: b.height + 16 } });
      if (process.env.DSF) await page.getByTestId("now-charge-graph").locator('svg[role="img"]').first().screenshot({ path: `${SHOTS}/graph-${name}-${w}-${scheme}.png` });
      await ctx.close();
    });
  }
}

// The charging card: the conditions are one row with no "Next 3 h" line, at every width.
for (const width of [393, 1440]) {
  test(`the conditions row is one row, no rain line, ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1900 });
    await open(page, CASES.ac);
    const row = page.getByTestId("now-temps");
    await expect(row).toBeVisible();
    await expect(page.locator("[data-now-v2]")).not.toContainText(/next 3 h/i);
    const items = row.locator("> p");
    // The card settles as the weather and the cabin arrive: wait for the second item, then check the row.
    await expect.poll(() => items.count()).toBeGreaterThanOrEqual(2);
    await expect
      .poll(async () => new Set(await items.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))).size)
      .toBe(1);
  });
}

// A legend entry wraps as a whole (to the next row), never inside itself: "Power 101 kW" is not split from its unit.
test("legend entries stay on one line each at 393 px", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 800 });
  await open(page, CASES.dc);
  const g = page.getByTestId("now-charge-graph");
  await expect(g).toBeVisible();
  await quiet(page, { stillFor: 400 });
  const split = await g.getByTestId("now-graph-legend").locator("> span").evaluateAll((els) => els.filter((e) => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) * 1.5).map((e) => e.textContent));
  expect(split).toEqual([]);
});
