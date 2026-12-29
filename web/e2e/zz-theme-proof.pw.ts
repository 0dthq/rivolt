// Throwaway: not for main. Two proofs, one run.
import AxeOld from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import AxeNew from "./axe";
import { stubApi } from "./stub";

const RULES = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

// Every change of the theme or the page colour, frame by frame, from the first frame.
async function record(page: Page, saved: string | null, seen: boolean) {
  await page.addInitScript(([s, m]) => {
    if (s) localStorage.setItem("rivolt.theme", s as string);
    if (m) localStorage.setItem("rivolt.money_tab_enabled", "1");
    else localStorage.removeItem("rivolt.money_tab_enabled");
    const log: string[] = [];
    (window as unknown as { log: string[] }).log = log;
    let last = "";
    const look = () => {
      if (document.body) {
        const now = `theme=${document.documentElement.getAttribute("data-theme")} bg=${getComputedStyle(document.body).backgroundColor} links=${document.querySelectorAll("a").length}`;
        if (now !== last) log.push(`${Math.round(performance.now())}ms ${(last = now)}`);
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, [saved, seen] as const);
}

for (const [name, saved] of [["saved light", "light"], ["auto on a light device", null]] as const) {
  for (const seen of [false, true]) {
    test(`first frame · ${name} · ${seen ? "app seen before" : "first time on this device"} · iphone`, async ({ browser }) => {
      const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
      const page = await ctx.newPage();
      await stubApi(page, { scenario: "parked", nowEndpoint: true });
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      await page.route("**/api/**", async (route) => {
        await held;
        await route.fallback();
      });
      await record(page, saved, seen);
      await page.goto("/");
      await expect.poll(() => page.evaluate(() => (window as unknown as { log: string[] }).log.length)).toBeGreaterThan(0);
      const whileHeld = await page.evaluate(() => (window as unknown as { log: string[] }).log.slice());
      release();
      await expect(page.getByTestId("now-live-link")).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
      const all = await page.evaluate(() => (window as unknown as { log: string[] }).log);
      console.log(`DIAG ${name} seen=${seen} held=${JSON.stringify(whileHeld)} all=${JSON.stringify(all)}`);
      await ctx.close();
    });
  }
}

// The fade stretched to 4 s, so it is still running when axe is called.
test("axe during the theme fade: the old call reads mid-fade colours, the new one waits · iphone", async ({ browser }) => {
  test.setTimeout(120_000);
  const contrast = async (Axe: typeof AxeOld) => {
    const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, colorScheme: "light" });
    const page = await ctx.newPage();
    await stubApi(page, { scenario: "parked", nowEndpoint: true, accessRefused: true });
    await page.addInitScript(() => {
      localStorage.setItem("rivolt.theme", "light");
      document.addEventListener("DOMContentLoaded", () => {
        const s = document.createElement("style");
        s.textContent = "* { transition-duration: 4s !important; }";
        document.head.append(s);
      });
    });
    await page.goto("/");
    await expect(page.getByTestId("access-refused")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const fading = await page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState === "running").length);
    console.log(`DIAG fading=${fading}, axe starts`);
    const report = () => page.evaluate(() => document.getAnimations().filter((a) => a instanceof CSSTransition && a.playState !== "finished").map((a) => { const t = (a.effect as KeyframeEffect).target!; return `${t.tagName}.${(t.getAttribute("class") ?? "").slice(0, 50)} ${(a as CSSTransition).transitionProperty} ${a.playState} at ${a.currentTime}`; }));
    const late = setTimeout(async () => console.log(`DIAG still unfinished after 15 s: ${JSON.stringify((await report()).slice(0, 8))}`), 15_000);
    const before = Date.now();
    const ax = await new Axe({ page }).withTags(RULES).exclude(".maplibregl-map").analyze();
    clearTimeout(late);
    console.log(`DIAG axe took ${Date.now() - before} ms`);
    await ctx.close();
    return { fading, violations: ax.violations.map((v) => `${v.id}:${v.nodes.length}`) };
  };
  const old = await contrast(AxeOld);
  const fixed = await contrast(AxeNew);
  console.log(`DIAG old=${JSON.stringify(old)} new=${JSON.stringify(fixed)}`);
  expect(old.fading).toBeGreaterThan(0);
  expect(old.violations.join()).toContain("color-contrast");
  expect(fixed.violations).toEqual([]);
});
