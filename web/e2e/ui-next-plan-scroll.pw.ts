import { expect, test } from "@playwright/test";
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

// #1984: the page above the map can change height while the smooth scroll to the map runs (here the heading goes, 120 ms in). The scroll was aimed
// once, so the map ended under the top bar by that much (at Safari's 300% text its Layers button was hidden there). Now the page is put right once
// the scroll comes to rest. On a busy phone (CI) the smooth scroll can also stop short of its aim; the second case cuts it short 200 ms in.
for (const cut of [false, true]) test(`@webkit phone: the map ends just under the top bar when the page above it changes during the scroll${cut ? ", and the scroll stops short" : ""}`, async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await stubApi(page, { demo: true, signedIn: false });
  await page.goto("/demo/trips/plan");
  await expect(page.locator("main h1")).toBeVisible();
  await page.evaluate((cut) => {
    const h = document.querySelector("main h1") as HTMLElement;
    h.style.minHeight = "60px";
    new MutationObserver((_, mo) => {
      if (!document.querySelector("[data-plan-area='map']:not([data-empty])")) return;
      mo.disconnect();
      window.setTimeout(() => { h.style.display = "none"; }, 120);
      if (cut) window.setTimeout(() => window.scrollTo({ top: window.scrollY, behavior: "instant" }), 200);
    }).observe(document.body, { childList: true, subtree: true });
  }, cut);
  await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
  await expect(page.locator("main h1")).toBeHidden();
  await settled(page, ["[data-plan-area='map']", "[data-plan-sheet]"]);
  const gap = () => page.evaluate(() => Math.round(document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  // The page is put right once the scroll comes to rest, so wait for the final gap itself: the smooth scroll passes through larger gaps on the
  // way (84 px was seen on a busy runner), and a lower bound alone passed on one of those and then failed the upper bound.
  await expect.poll(async () => { const g = await gap(); return g >= 6 && g <= 10 ? "under the top bar" : `gap ${g}px`; }, { timeout: 5000 }).toBe("under the top bar");
  await page.waitForTimeout(500);
  expect(await gap()).toBeGreaterThanOrEqual(6);
  expect(await gap()).toBeLessThanOrEqual(10);
  await ctx.close();
});

// The page above the map grows while the smooth scroll runs: the browser first moves the scroll along with the page, then the smooth scroll goes on from
// its own, lower place. That is not a person scrolling back; the map still ends under the top bar.
// On a busy phone it also stalls there, half way: that is no scroll back either.
for (const [at, stalls] of [[80, false], [130, false], [180, false], [80, true], [130, true], [180, true]] as const) test(`@webkit phone: the map ends just under the top bar when the page above it grows ${at} ms into the scroll${stalls ? " and stalls" : ""}`, async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await stubApi(page, { demo: true, signedIn: false });
  await page.goto("/demo/trips/plan");
  await expect(page.locator("main h1")).toBeVisible();
  await page.evaluate(([at, stalls]) => {
    const grow = () => {
      if (window.scrollY === 0) return;
      window.removeEventListener("scroll", grow);
      window.setTimeout(() => {
        (document.querySelector("main h1") as HTMLElement).style.marginBottom = "120px";
        let last = window.scrollY;
        const stall = () => {
          const y = window.scrollY;
          if (y >= last) return void (last = y);
          window.removeEventListener("scroll", stall);
          const end = performance.now() + 300;
          while (performance.now() < end);
        };
        if (stalls) window.addEventListener("scroll", stall);
      }, at);
    };
    window.addEventListener("scroll", grow);
  }, [at, stalls] as const);
  await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
  await expect(page.locator("main h1")).toHaveCSS("margin-bottom", "120px");
  const gap = () => page.evaluate(() => Math.round(document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  await expect.poll(async () => { const g = await gap(); return g >= 6 && g <= 10 ? "under the top bar" : `gap ${g}px`; }, { timeout: 5000 }).toBe("under the top bar");
  await page.waitForTimeout(500);
  expect(await gap()).toBeGreaterThanOrEqual(6);
  expect(await gap()).toBeLessThanOrEqual(10);
  await ctx.close();
});

// The page keeps putting itself right for 3 s after a plan arrives. A tap on the iPhone's clock scrolls to the top without a touch, wheel or key for
// the page, and so does a dragged scrollbar: the page took that for its own scroll still on the way and jumped back to the map.
for (const [behavior, when] of [["instant", "at rest"], ["smooth", "at rest"], ["smooth", "on its way"]] as const) test(`@webkit phone: scrolled back to the top right after planning, the page stays there · ${behavior}, ${when}`, async ({ browser }) => {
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
    };
    look();
  }, [behavior, when]);
  await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
  await page.waitForFunction(() => (window as unknown as { wentBack?: boolean }).wentBack && window.scrollY === 0);
  await page.waitForTimeout(3000); // the whole time in which the page may move itself
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await ctx.close();
});

// Two moments in which the page once took the way back to the top for its own scroll: just before it looks whether it has come to rest (150 ms after
// its last scroll; the browser has not told it of the new scroll yet), and after the window has changed its height, as the iPhone's toolbar does.
for (const moment of ["as the page looks whether it rests", "after the window has changed its height"] as const) test(`@webkit phone: scrolled back to the top right after planning, the page stays there · ${moment}`, async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "dark", reducedMotion: "no-preference" });
  const page = await ctx.newPage();
  await stubApi(page, { demo: true, signedIn: false });
  await page.goto("/demo/trips/plan");
  await page.evaluate((looks) => {
    const w = window as unknown as { rests?: boolean };
    let at = 0;
    let y = 0;
    window.addEventListener("scroll", () => { at = performance.now(); });
    const look = () => {
      const rests = window.scrollY > 0 && window.scrollY === y && performance.now() - at > 90;
      y = window.scrollY;
      if (!rests) return void requestAnimationFrame(look);
      w.rests = true;
      if (!looks) return;
      while (performance.now() - at < 170); // the page's own look is due, and comes right after this
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    look();
  }, moment === "as the page looks whether it rests");
  await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
  await page.waitForFunction(() => (window as unknown as { rests?: boolean }).rests);
  if (moment === "after the window has changed its height") {
    await page.setViewportSize({ width: 390, height: 784 });
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => { window.scrollTo({ top: 0, behavior: "instant" }); done(); }))));
  }
  await page.waitForTimeout(3000); // the whole time in which the page may move itself
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await ctx.close();
});
