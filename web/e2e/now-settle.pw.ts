import { expect, test } from "@playwright/test";
import { stubApi, type StubOptions } from "./stub";

// Nothing the reader can see under the Now card moves while the card's data comes in, on a first load (nothing remembered) and on a
// reload, with every read answering late and at its own time.
const charge = { elapsedMin: 90, soc: (m: number) => 40 + m * 0.136, kw: () => 11 };
const STATES: [string, StubOptions][] = [
  ["parked", { scenario: "parked", parkedCase: "overnight" }],
  ["charging", { scenario: "charging", chargeCase: charge }],
  ["driving", { scenario: "driving" }],
  ["asleep", { scenario: "asleep" }],
  ["offline", { scenario: "offline" }],
  ["waking often", { scenario: "parked", failedSleeps6h: 4 }],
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
        const w = window as unknown as { __tops: Record<string, number[]> };
        w.__tops = {};
        setInterval(() => {
          const seen = (key: string, el: Element | null) => {
            if (!el || getComputedStyle(el).visibility === "hidden") return;
            (w.__tops[key] ??= []).push(Math.round(el.getBoundingClientRect().top + window.scrollY));
          };
          seen("month", document.querySelector('[data-testid="now-month"]'));
          for (const a of document.querySelectorAll('section[aria-label="Now"] > a, section[aria-label="Now"] > [role="status"]')) seen(a.textContent ?? "alert", a);
        }, 25);
      });
      for (const load of ["first load", "reload"]) {
        if (load === "first load") await page.goto("/");
        else await page.reload();
        await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(2500);
        const tops = await page.evaluate(() => (window as unknown as { __tops: Record<string, number[]> }).__tops);
        for (const [what, at] of Object.entries(tops))
          expect.soft(Math.max(...at) - Math.min(...at), `${load}: "${what}" was seen at ${[...new Set(at)]}`).toBeLessThanOrEqual(2);
      }
    });
