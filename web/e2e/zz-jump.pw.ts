import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";
import { quiet } from "./settle";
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
        const w = window as unknown as { __samples: { top: number | null; sk: number | null }[]; __log: string[]; __last: string };
        w.__samples = []; w.__log = []; w.__last = "";
        setInterval(() => {
          const card = document.querySelector('[aria-label="Now"]');
          const m = document.querySelector('[data-testid="now-month"]');
          if (m) {
            const above: string[] = [];
            let el: Element | null = m;
            while (el && el.parentElement && el.parentElement.tagName !== "MAIN") {
              for (let p = el.previousElementSibling; p; p = p.previousElementSibling) above.push(`${p.getAttribute("aria-label") ?? p.getAttribute("data-testid") ?? p.tagName}=${Math.round(p.getBoundingClientRect().height)}`);
              el = el.parentElement;
            }
            const kids = card ? [...card.querySelectorAll("*")].filter((c) => c.getAttribute("data-testid")).map((c) => `${c.getAttribute("data-testid")}=${Math.round(c.getBoundingClientRect().height)}`) : [];
            const line = `top=${Math.round(m.getBoundingClientRect().top + window.scrollY)} vis=${getComputedStyle(m).visibility} above[${above.join(",")}] card[${kids.join(",")}] text[${(card as HTMLElement | null)?.innerText.replace(/\s+/g, " ").slice(0, 400)}]`;
            if (line !== w.__last) { w.__last = line; w.__log.push(`${Math.round(performance.now())} ${line}`); }
          }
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

      console.log("LOG\n" + (await page.evaluate(() => (window as unknown as { __log: string[] }).__log.join("\n"))));
      const sk = samples.map((x) => x.sk).filter((h): h is number => h != null);
      expect(sk.length, "the placeholder was on screen").toBeGreaterThan(3);
      expect(Math.max(...sk.map((h) => Math.abs(h - drawn))), `placeholder heights ${[...new Set(sk)]} px, card ${drawn} px`).toBeLessThanOrEqual(24);
      const tops = samples.map((x) => x.top).filter((t): t is number => t != null);
      expect(tops.length, "the month section was drawn").toBeGreaterThan(3);
      expect(Math.max(...tops) - Math.min(...tops), `the month section's top moved through ${[...new Set(tops)]}`).toBeLessThanOrEqual(2);
    });
  }
}

