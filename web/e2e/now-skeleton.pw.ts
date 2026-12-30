import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";

// The Now card's placeholder is as tall as the card, so what is under it does not jump down when the truck's state arrives.
{
  for (const width of [390, 768, 1024, 1280]) {
    test(`the Now placeholder matches the card's height (${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubApi(page, { nowEndpoint: true });
      await page.route(/\/api\/state\//, async (route) => {
        await new Promise((r) => setTimeout(r, 4000));
        await route.fallback();
      });
      await page.goto("/");
      const skeleton = page.getByTestId("now-skeleton");
      await expect(skeleton).toBeVisible();
      // The placeholder is swapped once when the vehicle list arrives (one for the other): read it until it holds still.
      let before = 0;
      await expect(async () => {
        before = (await skeleton.boundingBox())!.height;
      }).toPass();
      await expect(skeleton).toHaveCount(0, { timeout: 10_000 });
      // The card's own box, or its children's when the grid lays them out directly.
      const after = await page.getByRole("region", { name: "Now" }).evaluate((el) => {
        if (getComputedStyle(el).display !== "contents") return el.getBoundingClientRect().height;
        const r = [...el.children].map((c) => c.getBoundingClientRect());
        return Math.max(...r.map((x) => x.bottom)) - Math.min(...r.map((x) => x.top));
      });
      expect(Math.abs(after - before), `placeholder ${before} px, card ${after} px`).toBeLessThanOrEqual(24);
    });
  }
}

// A card with its graph is taller than one without: the placeholder takes the height the card had the last time, from the first paint (the vehicle is
// not known yet: the one picked last is), and the card keeps it while its graph's series is on its way. Sampled in the page every 25 ms from the
// reload on, with the vehicles, the state and the series each answering late: the placeholder is never far from the card, and the section under
// it (the month) does not move once it is drawn.
const GRAPH_KEYS = ["now_parked_graph"];
const kinds = [
  { name: "charging", graph: "now-charge-graph", opts: { scenario: "charging", chargeCase: { elapsedMin: 90, soc: (m: number) => 40 + m * 0.136, kw: () => 11 } } },
  { name: "parked", graph: "now-parked-graph", opts: { scenario: "parked", parkedCase: "overnight" } },
] as const;
for (const kind of kinds) {
  for (const [width, alert] of [[393, false], [1280, false], [1440, false], [393, true], [1280, true]] as const) {
    // With an alert under the card (the wake-up one) the card's own box is shorter than the section that is remembered for the placeholder.
    test(`the page does not jump while a ${kind.name} card's data arrives (${width}${alert ? ", with an alert" : ""})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubApi(page, { ...kind.opts, nowEndpoint: true, designPreview: GRAPH_KEYS, ...(alert ? { failedSleeps6h: 4 } : {}) });
      await page.goto("/");
      await expect(page.getByTestId(kind.graph)).toBeVisible();
      // The height is stored once the card stops growing.
      await expect.poll(() => page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights"))).not.toBeNull();
      if (alert) await expect(page.getByText(/woke up 4 times/)).toBeVisible();
      await quiet(page);
      const drawn = await page.getByRole("region", { name: "Now" }).evaluate((el) => {
        if (getComputedStyle(el).display !== "contents") return el.getBoundingClientRect().height;
        const r = [...el.children].map((c) => c.getBoundingClientRect());
        return Math.max(...r.map((x) => x.bottom)) - Math.min(...r.map((x) => x.top));
      });

      const late = (re: RegExp, ms: number) =>
        page.route(re, async (route) => {
          await new Promise((r) => setTimeout(r, ms));
          await route.fallback();
        });
      await late(/\/api\/vehicles$/, 500);
      await late(/\/api\/state\//, 1200);
      await late(/\/api\/(charges$|samples|vehicles\/[^/]+\/parked-series)/, 1600);
      await page.addInitScript(() => {
        const w = window as unknown as { __samples: { top: number | null; sk: number | null }[] };
        w.__samples = [];
        setInterval(() => {
          const month = document.querySelector('[data-testid="now-month"]');
          const sk = document.querySelector('[data-testid="now-skeleton"]');
          w.__samples.push({
            top: month && getComputedStyle(month).visibility !== "hidden" ? Math.round(month.getBoundingClientRect().top + window.scrollY) : null,
            sk: sk ? Math.round(sk.getBoundingClientRect().height) : null,
          });
        }, 25);
      });
      await page.reload();
      // Three late answers in a row, later still on the slowed page.
      await expect(page.getByTestId(kind.graph)).toBeVisible({ timeout: process.env.E2E_SLOW ? 30_000 : 10_000 });
      await quiet(page);
      const samples = await page.evaluate(() => (window as unknown as { __samples: { top: number | null; sk: number | null }[] }).__samples);

      const sk = samples.map((x) => x.sk).filter((h): h is number => h != null);
      expect(sk.length, "the placeholder was on screen").toBeGreaterThan(3);
      expect(Math.max(...sk.map((h) => Math.abs(h - drawn))), `placeholder heights ${[...new Set(sk)]} px, card ${drawn} px`).toBeLessThanOrEqual(24);
      const tops = samples.map((x) => x.top).filter((t): t is number => t != null);
      expect(tops.length, "the month section was drawn").toBeGreaterThan(3);
      expect(Math.max(...tops) - Math.min(...tops), `the month section's top moved through ${[...new Set(tops)]}`).toBeLessThanOrEqual(2);
    });
  }
}

// The series often answers after the page is already shown (it waits 4 s at most). The graph that arrives takes the room its placeholder had, so
// nothing under the card moves, whatever the answer holds.
// At 360 the overnight tiles and projection take more lines: content taller than the placeholder guessed.
for (const width of [360, 393, 1280, 1440]) {
  for (const parkedCase of ["overnight", "short"] as const) {
    test(`a parked graph arriving after the page is shown moves nothing (${parkedCase}, ${width})`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await stubApi(page, { scenario: "parked", parkedCase, parkedDelayMs: 9_000, nowEndpoint: true, designPreview: GRAPH_KEYS });
      await page.goto("/");
      await expect(page.getByTestId("now-parked-pending")).toBeVisible({ timeout: 8_000 });
      await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 8_000 });
      const monthTop = () => page.getByTestId("now-month").evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY));
      await quiet(page, { held: /parked-series/ });
      const before = await monthTop();
      await expect(page.getByTestId("now-parked-graph")).toBeVisible({ timeout: 20_000 });
      await quiet(page);
      const after = await monthTop();
      expect(Math.abs(after - before), `month at ${before}, then ${after}`).toBeLessThanOrEqual(2);
    });
  }
}

// The hold keeps the card at its remembered height while the series is on its way: that height read back is not a new measurement, so a once
// taller card ages out of the memory instead of holding itself up.
test("a remembered height that is too tall comes down over three loads", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await stubApi(page, { ...kinds[0].opts, nowEndpoint: true, designPreview: GRAPH_KEYS });
  await page.goto("/");
  await expect(page.getByTestId("now-charge-graph")).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights"))).not.toBeNull();
  await quiet(page);
  const seed = await page.evaluate(() => {
    const all = JSON.parse(window.localStorage.getItem("rivolt.nowCardHeights")!) as Record<string, number | number[]>;
    for (const k of Object.keys(all).filter((x) => !x.endsWith(":r"))) {
      all[k] = 1100;
      all[k + ":r"] = [1100];
    }
    window.localStorage.setItem("rivolt.nowCardHeights", JSON.stringify(all));
    return Object.keys(all).filter((x) => !x.endsWith(":r"));
  });
  await page.route(/\/api\/(charges$|samples)/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.fallback();
  });
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(page.getByTestId("now-charge-graph")).toBeVisible({ timeout: 10_000 });
    await quiet(page);
  }
  const top = await page.evaluate((keys) => {
    const all = JSON.parse(window.localStorage.getItem("rivolt.nowCardHeights")!) as Record<string, number>;
    return keys.map((k) => all[k]);
  }, seed);
  expect(Math.max(...top), `remembered heights ${top}`).toBeLessThan(1100);
});

test("sign-out forgets the remembered heights", async ({ page }) => {
  await stubApi(page, { scenario: "charging", nowEndpoint: true, designPreview: [] });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights"))).not.toBeNull();
  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out of Rivolt", exact: true }).click();
  await page.waitForURL(/\/login/);
  expect(await page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights"))).toBeNull();
});
