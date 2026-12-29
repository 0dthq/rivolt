import { expect, test, type Browser } from "@playwright/test";
import { settled } from "./settle";
import { stubApi } from "./stub";

// Phone, map-first: when a plan arrives the page brings the map into view by itself, so
// it fills the space between the top bar and the sheet's peek. No manual scroll.
for (const theme of ["dark", "light"] as const) {
  test(`phone: the map is in view above the peek right after planning · ${theme}`, async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: theme, reducedMotion: "reduce" });
    const page = await ctx.newPage();
    await page.addInitScript(([t]) => {
      localStorage.setItem("rivolt.theme", t);
    }, [theme]);
    await stubApi(page, { demo: true, signedIn: false });
    await page.goto("/demo/trips/plan");
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
    await expect(page.locator("[data-plan-area='map'] .maplibregl-marker").first()).toBeVisible();
    // The page brings the map into view by itself; wait for the scroll and the map's fit to finish, not for a guessed time.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await settled(page, ["[data-plan-area='map']", "[data-plan-sheet]"]);
    const res = await page.evaluate(() => {
      const sheet = document.querySelector("[data-plan-sheet]")!.getBoundingClientRect();
      const bar = document.querySelector("header.sticky")!.getBoundingClientRect();
      const map = document.querySelector("[data-plan-area='map']")!.getBoundingClientRect();
      const top = Math.max(map.top, bar.bottom);
      const visible = Math.max(0, Math.min(map.bottom, sheet.top) - top);
      const markers = [...document.querySelectorAll("[data-plan-area='map'] .maplibregl-marker")].map((m) => m.getBoundingClientRect());
      const hidden = markers.filter((m) => m.top < bar.bottom || m.bottom > sheet.top).length;
      return { scrollY: window.scrollY, visible, frac: visible / sheet.top, hidden, n: markers.length, focusInMap: !!document.activeElement?.closest("[data-plan-area='map']") };
    });
    expect(res.scrollY).toBeGreaterThan(0);
    expect(res.frac).toBeGreaterThanOrEqual(0.6);
    expect(res.n).toBeGreaterThan(1);
    expect(res.hidden).toBe(0);
    // The scroll doesn't steal focus into the map.
    expect(res.focusInMap).toBe(false);
    await page.screenshot({ path: `e2e/__screenshots__/plan-phone-scroll-${theme}.png` });
    await ctx.close();
  });
}

// When a plan arrives the page scrolls once, after the page above the map has stood still for a moment, and does not look again. Earlier versions kept
// correcting the scroll for 3 s and had to guess whether a person or the browser had moved the page; on a busy phone they guessed wrong (#3062).
type W = { shown?: number; stood?: boolean; scrolls: { at: number; top: number }[] };
// evenFrames: every frame tells the page it came 16 ms after the last one, so that a busy runner's long frames can't use up the page's 100 ms or its second.
async function openPlanner(browser: Browser, evenFrames = false) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  // Notes when the map has its plan, and every scroll the page itself asks for.
  await page.addInitScript(() => {
    const w = window as unknown as W;
    w.scrolls = [];
    const own = window.scrollTo.bind(window);
    window.scrollTo = ((o: ScrollToOptions) => { w.scrolls.push({ at: performance.now(), top: o.top ?? 0 }); own(o); }) as typeof window.scrollTo;
    new MutationObserver((_, mo) => {
      if (!document.querySelector("[data-plan-area='map']:not([data-empty])")) return;
      mo.disconnect();
      w.shown = performance.now();
      window.dispatchEvent(new Event("plan-shown"));
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });
  if (evenFrames) await page.addInitScript(() => {
    const own = window.requestAnimationFrame.bind(window);
    let frame = 0;
    const count = () => { frame++; own(count); };
    own(count);
    window.requestAnimationFrame = (cb) => own(() => cb(frame * 16));
  });
  await stubApi(page, { demo: true, signedIn: false });
  await page.goto("/demo/trips/plan");
  await expect(page.locator("main h1")).toBeVisible();
  const plan = async () => {
    await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
    await page.waitForFunction(() => (window as unknown as W).shown);
  };
  return { ctx, page, plan };
}

for (const [what, height] of [["grows", "160px"], ["shrinks", "0px"]] as const) test(`@webkit phone: the page above the map ${what} just after the plan arrives, and the one scroll still ends with the map under the top bar`, async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser, true);
  await page.evaluate((height) => {
    const h = document.querySelector("main h1") as HTMLElement;
    h.style.height = "60px";
    window.addEventListener("plan-shown", () => { requestAnimationFrame(() => requestAnimationFrame(() => { h.style.height = height; })); });
  }, height);
  await plan();
  const gap = () => page.evaluate(() => Math.round(document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  await expect.poll(async () => { const g = await gap(); return g >= 6 && g <= 10 ? "under the top bar" : `gap ${g}px`; }, { timeout: 5000 }).toBe("under the top bar");
  await page.waitForTimeout(500);
  expect(await gap()).toBeGreaterThanOrEqual(6);
  expect(await gap()).toBeLessThanOrEqual(10);
  expect(await page.evaluate(() => (window as unknown as W).scrolls.length)).toBe(1);
  await ctx.close();
});

// A late scroll would surprise someone who is already reading.
test("@webkit phone: a page that keeps moving after the plan arrives is not scrolled at all", async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser, true);
  await page.evaluate(() => {
    const h = document.querySelector("main h1") as HTMLElement;
    let n = 0;
    window.addEventListener("plan-shown", () => {
      const move = () => { h.style.marginBottom = `${10 + (n++ % 2) * 20}px`; if (n < 90) requestAnimationFrame(move); else (window as unknown as W).stood = true; };
      move();
    });
  });
  await plan();
  await page.waitForFunction(() => (window as unknown as W).stood);
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => [window.scrollY, (window as unknown as W).scrolls.length])).toEqual([0, 0]);
  await ctx.close();
});

for (const by of ["touchstart", "pointerdown", "wheel", "keydown"] as const) test(`@webkit phone: once the person has taken over, the page does not scroll by itself · ${by}`, async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser);
  await page.evaluate((by) => {
    window.addEventListener("plan-shown", () => { requestAnimationFrame(() => requestAnimationFrame(() => { document.querySelector("main h1")!.dispatchEvent(new Event(by, { bubbles: true })); })); });
  }, by);
  await plan();
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => [window.scrollY, (window as unknown as W).scrolls.length])).toEqual([0, 0]);
  await ctx.close();
});

// A tap on the iPhone's clock scrolls to the top without a touch, wheel or key for the page, and so does a dragged scrollbar: the page stays there.
// "On a busy phone" every frame of the way back takes 120 ms, so the page hears of it in very few steps.
for (const [behavior, when] of [["instant", "at rest"], ["smooth", "at rest"], ["smooth", "on its way"], ["smooth", "on its way, on a busy phone"]] as const) test(`@webkit phone: scrolled back to the top right after planning, the page stays there · ${behavior}, ${when}`, async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await stubApi(page, { demo: true, signedIn: false });
  await page.goto("/demo/trips/plan");
  // In the page, so it happens as soon as the page rests on the map (or is part of the way there), inside the 3 s.
  await page.evaluate(([behavior, when]) => {
    const w = window as unknown as { wentBack?: boolean };
    let last = 0;
    let same = 0;
    const look = () => {
      const y = window.scrollY;
      same = y > 0 && y === last ? same + 1 : 0;
      last = y;
      if (when === "at rest" ? same < 5 : y < 100) return void requestAnimationFrame(look);
      window.scrollTo({ top: 0, behavior: behavior as ScrollBehavior });
      w.wentBack = true;
      if (!when.endsWith("busy phone")) return;
      const end = performance.now() + 1500;
      const slow = () => {
        const until = performance.now() + 120;
        while (performance.now() < until);
        if (performance.now() < end) requestAnimationFrame(slow);
      };
      requestAnimationFrame(slow);
    };
    look();
  }, [behavior, when]);
  await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
  await page.waitForFunction(() => (window as unknown as { wentBack?: boolean }).wentBack && window.scrollY === 0);
  await page.waitForTimeout(3000);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await ctx.close();
});
