import { expect, test } from "@playwright/test";
import { quiet } from "./settle";
import { stubApi, type StubOptions } from "./stub";

// While the card's data comes in, nothing the reader can see moves down or up: every line of text inside the card from its first frame, the
// placeholder and the month under it, and no link or button once it can be seen and pressed, on a
// first load (nothing remembered) and on a reload, with every read answering late and at its own time.
const charge = { elapsedMin: 90, soc: (m: number) => 40 + m * 0.136, kw: () => 11 };
const STATES: [string, StubOptions][] = [
  ["parked", { scenario: "parked", parkedCase: "overnight" }],
  ["parked away", { scenario: "parked", parkedCase: "overnight", parkedPlace: "away" }],
  ["charging", { scenario: "charging", chargeCase: charge }],
  ["driving", { scenario: "driving" }],
  ["asleep", { scenario: "asleep", parkedCase: "overnight" }],
  ["offline", { scenario: "offline", parkedCase: "overnight" }],
  ["waking often", { scenario: "parked", parkedCase: "overnight", failedSleeps6h: 4 }],
  ["access refused", { scenario: "parked", parkedCase: "overnight", accessRefused: true }],
];
const LATE: [RegExp, number][] = [
  [/\/api\/vehicles$/, 300],
  [/\/api\/state\//, 700],
  [/\/now(\?|$)/, 1000],
  [/\/api\/(charges|samples|live|sessions|drives|weather|vehicles\/)/, 1300],
  [/\/api\/(sleep-activity|milestones)/, 1700],
];

for (const [name, opts] of STATES)
  for (const [width, height] of [[393, 659], [1280, 900]] as const)
    test(`@webkit what is under the Now card stays put: ${name}, ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await stubApi(page, { ...opts, nowEndpoint: true, designPreview: ["now_parked_graph"] });
      await page.route(/\/api\//, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const ms = LATE.find(([re]) => re.test(path))?.[1] ?? 0;
        if (ms) await new Promise((r) => setTimeout(r, ms));
        await route.fallback();
      });
      await page.addInitScript(() => {
        const w = window as unknown as { __boxes: { what: string; tops: number[]; lefts: number[] }[] };
        w.__boxes = [];
        // By what it says and which of those it is, not by element: a layout that redraws its lines in new elements has moved them.
        const known = new Map<string, (typeof w.__boxes)[number]>();
        setInterval(() => {
          const card = document.querySelector("[data-now-v2]");
          const lines = card
            ? [...card.querySelectorAll("*")].filter((e) => [...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim()))
            : [];
          if (card) lines.push(...document.querySelectorAll('[data-testid="now-month-pending"]'));
          const nth = new Map<string, number>();
          for (const el of new Set([...document.querySelectorAll('[data-testid="now-month"], a, button, [role="status"]'), ...lines])) {
            const r = el.getBoundingClientRect();
            if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
            const what = el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 40) ?? el.tagName;
            nth.set(what, (nth.get(what) ?? 0) + 1);
            const key = `${what}#${nth.get(what)}`;
            let box = known.get(key);
            if (!box) {
              known.set(key, (box = { what, tops: [], lefts: [] }));
              w.__boxes.push(box);
            }
            box.tops.push(Math.round(r.top + window.scrollY));
            // A line of text may move sideways as its neighbour's figure arrives; a control may not move at all.
            box.lefts.push(el.matches('a, button, [role="status"]') ? Math.round(r.left) : 0);
          }
        }, 25);
      });
      for (const load of ["first load", "reload"]) {
        if (load === "first load") await page.goto("/");
        else await page.reload();
        await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
        await quiet(page);
        const boxes = await page.evaluate(() => (window as unknown as { __boxes: { what: string; tops: number[]; lefts: number[] }[] }).__boxes);
        expect(boxes.map((x) => x.what)).toContain("now-month");
        const span = (at: number[]) => Math.max(...at) - Math.min(...at);
        for (const { what, tops, lefts } of boxes)
          expect.soft(Math.max(span(tops), span(lefts)), `${load}: "${what}" was seen at y ${[...new Set(tops)]}, x ${[...new Set(lefts)]}`).toBeLessThanOrEqual(2);
      }
    });

// The page never stays half empty: a read that fails lets the month in at once, a slow or silent one after a few seconds, and until
// then a placeholder stands where the month will be.
const TROUBLE: [string, RegExp, "fails" | "slow" | "silent"][] = [
  ["the sleep record fails", /\/api\/sleep-activity/, "fails"],
  ["the sleep record takes 10 s", /\/api\/sleep-activity/, "slow"],
  ["the sleep record never answers", /\/api\/sleep-activity/, "silent"],
  ["the truck's state never answers", /\/api\/state\//, "silent"],
];

for (const [name, read, how] of TROUBLE)
  test(`@webkit the month comes when ${name}`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
    await page.route(read, async (route) => {
      if (how === "fails") return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      if (how === "silent") return;
      await new Promise((r) => setTimeout(r, 10_000));
      await route.fallback();
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __pending: { from?: number; to?: number } };
      w.__pending = {};
      setInterval(() => {
        const there = !!document.querySelector('[data-testid="now-month-pending"]');
        if (there) w.__pending.from ??= performance.now();
        else if (w.__pending.from !== undefined) w.__pending.to ??= performance.now();
      }, 25);
    });
    await page.goto("/");
    if (how !== "fails") await expect(page.getByTestId("now-month-pending")).toBeVisible();
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: process.env.E2E_SLOW ? 14_000 : 9_000 });
    await expect(page.getByTestId("now-month-pending")).toHaveCount(0);
    const { from, to } = await page.evaluate(() => (window as unknown as { __pending: { from?: number; to?: number } }).__pending);
    const held = from !== undefined && to !== undefined ? to - from : 0;
    if (how === "fails") expect(held, "a failed read is not waited for").toBeLessThan(process.env.E2E_SLOW ? 6_000 : 3_000);
    else expect(held, "held for the set time, no longer").toBeGreaterThan(3_000);
    // Never past the hard end (lib/useSettled); a slowed page's reads come back late, which moves the wait's start.
    expect(held).toBeLessThan(process.env.E2E_SLOW ? 11_000 : 6_000);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

test("@webkit a parked truck with no graph to draw: its room is closed before the month shows", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  await page.route(/parked-series/, async (route) => {
    await new Promise((r) => setTimeout(r, 1_300));
    await route.fallback();
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __early: boolean; __held: boolean };
    setInterval(() => {
      const pending = document.querySelector('[data-testid="now-parked-pending"]');
      const month = document.querySelector('[data-testid="now-month"]');
      if (pending) w.__held = true;
      if (pending && month && getComputedStyle(month).visibility !== "hidden") w.__early = true;
    }, 25);
  });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: process.env.E2E_SLOW ? 14_000 : 9_000 });
  await expect(page.getByTestId("now-parked-pending")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __held: boolean }).__held), "the room was held").toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __early?: boolean }).__early ?? false), "the month came before the room closed").toBe(false);
});

// A read the graph waits for fails: its room is given up then, not after the retries, so nothing moves once it can be seen.
// The same when it fails once and the retry answers.
for (const [what, read] of [["open charge", /\/api\/charges(\?|$)/], ["samples", /\/api\/samples/]] as [string, RegExp][])
  for (const times of [Infinity, 1])
  test(`@webkit a ${what} read that fails ${times === 1 ? "once" : "every time"} moves nothing once it is seen`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "charging", chargeCase: charge, nowEndpoint: true, designPreview: ["now_parked_graph"] });
    let failed = 0;
    await page.route(read, (route) => (failed++ < times ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback()));
    await page.addInitScript(() => {
      const w = window as unknown as { __at: Record<string, number[]> };
      w.__at = {};
      setInterval(() => {
        const nth: Record<string, number> = {};
        for (const el of document.querySelectorAll('[data-testid="now-month"], main button')) {
          const r = el.getBoundingClientRect();
          if (!r.height || getComputedStyle(el).visibility === "hidden") continue;
          const what = el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.textContent!.trim();
          nth[what] = (nth[what] ?? 0) + 1;
          (w.__at[`${what}#${nth[what]}`] ??= []).push(Math.round(r.top + window.scrollY));
        }
      }, 25);
    });
    await page.goto("/");
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
    // Past the last retry of a failed read, when the room used to close.
    await page.waitForTimeout(9_000);
    const at = await page.evaluate(() => (window as unknown as { __at: Record<string, number[]> }).__at);
    for (const [name, tops] of Object.entries(at)) expect.soft(Math.max(...tops) - Math.min(...tops), `"${name}" moved`).toBeLessThanOrEqual(2);
  });

// The graph's room is not given up on a clock: an answer long after the month is up fills it and moves nothing.
for (const [width, height] of [[393, 659], [1440, 900]] as const)
  test(`@webkit a parked graph that answers after the month is up moves nothing (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
    let release = () => {};
    const late = new Promise<void>((r) => (release = r));
    await page.route(/parked-series/, async (route) => {
      await late;
      await route.fallback();
    });
    await page.goto("/");
    const month = page.getByTestId("now-month");
    await expect(month).toBeVisible({ timeout: 20_000 });
    await quiet(page, { held: /parked-series/ });
    const before = (await month.boundingBox())!.y;
    release();
    await expect(page.getByTestId("now-parked-graph")).toBeVisible();
    await quiet(page);
    expect(Math.abs((await month.boundingBox())!.y - before), "the month section moved").toBeLessThanOrEqual(2);
  });

test("@webkit a drive with no answer from /now still says its figures", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "driving", nowEndpoint: true });
  await page.route(/\/api\/vehicles\/[^/]+\/now(\?|$)/, () => {});
  await page.goto("/");
  await expect(page.getByTestId("now-slot-figures")).toBeVisible({ timeout: 6_000 });
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("@webkit coming back to Now hides nothing", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
  await quiet(page);
  await page.getByRole("link", { name: "Activity" }).first().click();
  await expect(page.getByTestId("now-month")).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as { __blink: boolean };
    w.__blink = false;
    new MutationObserver(() => {
      if (document.documentElement.hasAttribute("data-settling") || document.querySelector('[data-testid="now-month-pending"]')) w.__blink = true;
    }).observe(document.documentElement, { attributes: true, childList: true, subtree: true });
  });
  await page.getByRole("link", { name: "Now" }).first().click();
  await expect(page.getByTestId("now-month")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __blink: boolean }).__blink)).toBe(false);
});
