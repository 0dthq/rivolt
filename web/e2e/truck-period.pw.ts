import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { stubApi } from "./stub";

// Truck's period picker belongs to one card (Sleep and idle-awake) and sits in its header, not in the page's.
const SHOTS = path.join(process.cwd(), "e2e", "__screenshots__");
test.beforeAll(() => fs.mkdirSync(SHOTS, { recursive: true }));

for (const [name, vp] of [
  ["393", { width: 393, height: 852 }],
  ["1280", { width: 1280, height: 900 }],
] as const) {
  test(`truck: the period picker is in the sleep card and fits · ${name}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: "dark", deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    await stubApi(page);
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/api/sleep-activity")) asked.push(new URL(r.url()).searchParams.get("since")!); });
    // As from Now's idle-awake tile.
    await page.goto("/truck#sleep");
    const card = page.locator("section#sleep");
    // The graph itself: the period picker's arrows are icons, so the card has an svg before its figures are in.
    const chart = card.locator(":not(.ui-icon) > svg").first();
    const scope = page.getByRole("group", { name: "Time scope" });
    await expect(scope).toHaveCount(1);
    await expect(card.getByRole("group", { name: "Time scope" })).toBeVisible();
    await expect(page.locator("[data-ui-header] .ui-period")).toHaveCount(0);
    await expect(chart).toBeVisible();

    const fits = async (parts: string[]) => {
      const b = await card.evaluate((c, sel) => {
        const r = (e: Element) => { const x = e.getBoundingClientRect(); return { l: x.left, t: x.top, r: x.right, b: x.bottom }; };
        return { head: r(c.querySelector("header")!), title: r(c.querySelector("header h2")!), parts: sel.map((s) => r(c.querySelector(s)!)) };
      }, parts);
      for (const [i, p] of b.parts.entries()) {
        expect(p.l, `${parts[i]} inside the header`).toBeGreaterThanOrEqual(b.head.l);
        expect(p.r, `${parts[i]} inside the header`).toBeLessThanOrEqual(b.head.r);
        expect(p.l >= b.title.r || p.t >= b.title.b - 1, `${parts[i]} clear of the title`).toBe(true);
      }
      return b;
    };
    await fits([".ui-period-bar"]);
    await card.screenshot({ path: path.join(SHOTS, `truck-period-${name}.png`) });

    // Another period: its days are asked for, and the page stays where it is.
    const y = await page.evaluate(() => { window.scrollBy(0, -60); return window.scrollY; });
    const n = asked.length;
    await scope.getByRole("button", { name: "Previous period" }).click();
    await expect.poll(() => asked.length).toBe(n + 1);
    expect(Date.parse(asked[n])).toBeLessThan(Date.parse(asked[n - 1]));
    await expect(chart).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBe(y);

    if (name === "393") {
      const bar = (await scope.locator(".ui-period-bar").boundingBox())!;
      await scope.getByRole("button", { name: /^Time scope:/ }).click();
      const b = await fits([".ui-period-bar", "[data-period-panel]"]);
      expect(b.parts[1].t, "the choices open under the bar").toBeGreaterThanOrEqual(b.parts[0].b - 1);
      expect(Math.abs((await scope.locator(".ui-period-bar").boundingBox())!.x - bar.x), "the bar stays put").toBeLessThan(2);
      await card.screenshot({ path: path.join(SHOTS, `truck-period-${name}-open.png`) });
    }
    await ctx.close();
  });
}
