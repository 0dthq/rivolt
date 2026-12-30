import { expect, test, type Browser } from "@playwright/test";
import { quiet, settled } from "./settle";
import { DEMO_PLAN, stubApi } from "./stub";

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

// When a plan arrives the page is put at the map at once. For a second it goes along with what changes above the map, as long as nobody has moved it.
type W = { shown?: number; scrolls: { at: number; top: number }[] };
async function openPlanner(browser: Browser, ownFrames = false) {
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
  // The suite's fixed clock replaces requestAnimationFrame; ownFrames puts the browser's back (Chromium runs these scripts in the order they are added).
  if (ownFrames) await page.addInitScript(() => { (window as unknown as { raf: unknown }).raf = window.requestAnimationFrame.bind(window); });
  await stubApi(page, { demo: true, signedIn: false });
  if (ownFrames) await page.addInitScript(() => { window.requestAnimationFrame = (window as unknown as { raf: typeof window.requestAnimationFrame }).raf; });
  await page.goto("/demo/trips/plan");
  await expect(page.locator("main h1")).toBeVisible();
  const plan = async () => {
    await page.getByTestId("demo-presets").getByRole("button", { name: /LA to Las Vegas/ }).click();
    await page.waitForFunction(() => (window as unknown as W).shown);
  };
  return { ctx, page, plan };
}

for (const [what, height] of [["grows", "160px"], ["shrinks", "0px"]] as const) test(`@webkit phone: the page above the map ${what} just after the plan arrives, and the map still ends under the top bar`, async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser);
  await page.evaluate((height) => {
    const h = document.querySelector("main h1") as HTMLElement;
    h.style.height = "60px";
    window.addEventListener("plan-shown", () => { requestAnimationFrame(() => requestAnimationFrame(() => { h.style.height = height; })); });
  }, height);
  await plan();
  const gap = () => page.evaluate(() => Math.round(document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  await expect.poll(async () => { const g = await gap(); return g >= 6 && g <= 10 ? "under the top bar" : `gap ${g}px`; }, { timeout: 5000 }).toBe("under the top bar");
  await quiet(page, { stillFor: 500 });
  expect(await gap()).toBeGreaterThanOrEqual(6);
  expect(await gap()).toBeLessThanOrEqual(10);
  await ctx.close();
});

// A slow phone: one frame of 150 ms right after the plan, and the page grows two frames later. A page that scrolls once, to where the map was, ends short.
for (const frames of ["the suite's clock", "the browser's own frames"]) test(`phone: the page above the map grows after one long frame, and the map still ends under the top bar · ${frames}`, async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser, frames === "the browser's own frames");
  await page.evaluate(() => {
    const h = document.querySelector("main h1") as HTMLElement;
    h.style.height = "60px";
    window.addEventListener("plan-shown", () => { requestAnimationFrame(() => {
      for (const from = performance.now(); performance.now() - from < 150;);
      requestAnimationFrame(() => requestAnimationFrame(() => { h.style.height = "160px"; }));
    }); });
  });
  await plan();
  await quiet(page, { stillFor: 2000 });
  const gap = await page.evaluate(() => Math.round(document.querySelector("[data-plan-area='map']")!.getBoundingClientRect().top - document.querySelector("header.sticky")!.getBoundingClientRect().bottom));
  expect(gap).toBeGreaterThanOrEqual(6);
  expect(gap).toBeLessThanOrEqual(10);
  await ctx.close();
});

// A late scroll would surprise someone who is already reading.
test("@webkit phone: what changes above the map later than a second after the plan does not scroll the page", async ({ browser }) => {
  const { ctx, page, plan } = await openPlanner(browser);
  await plan();
  await page.waitForFunction(() => performance.now() - (window as unknown as W).shown! > 1500); // past the second in which the page goes along
  const asked = () => page.evaluate(() => (window as unknown as W).scrolls.length);
  const before = await asked();
  expect(before).toBeGreaterThan(0);
  await page.evaluate(() => { (document.querySelector("main h1") as HTMLElement).style.height = "160px"; });
  await quiet(page, { stillFor: 500 });
  expect(await asked()).toBe(before);
  await ctx.close();
});

// Signed in, with a plan that takes as long as the test wants. The form was open and changed, so there is no plan on screen when Plan is pressed.
async function planAgain(browser: Browser, width: number, down: number) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: width < 600, colorScheme: "dark", reducedMotion: "no-preference", timezoneId: "America/Chicago" });
  const page = await ctx.newPage();
  const [from, to] = [{ lat: 39.74, lon: -104.99, label: "Denver" }, { lat: 41.88, lon: -87.63, label: "Chicago" }];
  await stubApi(page, { designPreview: ["plan_v2"] });
  await page.route("**/api/trips/zones", (r) => r.fulfill({ json: { zones: (r.request().postDataJSON() as { points: unknown[] }).points.map(() => "America/Chicago") } }));
  await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "st-a", name: "Way back", created_at: "2026-10-17T00:00:00Z", updated_at: "2026-10-17T00:00:00Z", inputs: { origin: from, destination: to, extra_stops: [], departure_at: "" }, plan: DEMO_PLAN }] }));
  let answer = () => {};
  const answered = new Promise<void>((done) => { answer = done; });
  await page.route("**/api/trips/plan", async (r) => { await answered; await r.fulfill({ json: DEMO_PLAN }); });
  await page.goto("/trips/plan");
  await page.getByRole("tab", { name: "Saved" }).click();
  await page.getByRole("button", { name: /Way back/ }).click();
  await expect(page.locator("[data-save-trip]")).toBeVisible();
  const swap = page.getByRole("button", { name: /swap/i });
  await expect(async () => {
    if (await swap.isHidden()) await page.locator("[data-plan-edit]").click({ timeout: 1000 });
    await expect(swap).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await swap.click();
  await settled(page, ["[data-plan-submit]"]);
  const asked = page.waitForRequest("**/api/trips/plan");
  await page.evaluate((down) => {
    window.scrollTo({ top: down, behavior: "instant" });
    (document.querySelector("[data-plan-submit] button") as HTMLElement).click();
  }, down);
  await asked;
  const place = () => page.evaluate(() => {
    const bar = document.querySelector("header.sticky")!.getBoundingClientRect().bottom;
    const at = document.querySelector("[data-plan-bar][data-collapsed='true']") ?? document.querySelector("[data-plan-area='map']:not([data-empty])");
    return at ? Math.abs(at.getBoundingClientRect().top - bar - 8) <= 2 ? "under the top bar" : `${Math.round(at.getBoundingClientRect().top - bar)} px under it` : "no plan";
  });
  return { ctx, page, answer, place };
}

// The form folds when the plan arrives, and the browser may move the page for that. That is no person scrolling.
for (const down of [0, 300, 5000]) test(`@webkit phone: planning again from ${down} px down brings the plan under the top bar`, async ({ browser }) => {
  const { ctx, answer, place } = await planAgain(browser, 390, down);
  answer();
  await expect.poll(place).toBe("under the top bar");
  await ctx.close();
});

// What the person does while the plan is made decides, not how the page moves. A tap is no scroll: people tap while they wait.
for (const [what, stays] of [["a tap", false], ["Space held on a button", false], ["a swipe", true], ["the wheel", true], ["a scroll key", true], ["typing in a field", true]] as const) test(`@webkit phone: ${what} while the plan is made ${stays ? "keeps the page where it is" : "still brings the plan under the top bar"}`, async ({ browser }) => {
  const { ctx, page, answer, place } = await planAgain(browser, 390, 0);
  const box = (await page.locator("main h1").boundingBox())!;
  const [x, y] = [box.x + 20, box.y + 10];
  if (what === "a tap") await page.touchscreen.tap(x, y);
  if (what === "Space held on a button") await page.evaluate(() => {
    const button = document.querySelector("main")!.appendChild(document.createElement("button"));
    button.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, repeat: true }));
    button.remove();
  });
  if (what === "a scroll key") await page.keyboard.press("ArrowUp");
  if (what === "the wheel") await page.evaluate(() => { document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 1 })); });
  // No engine here can make a real swipe: the touches as an iPhone sends them.
  if (what === "a swipe") await page.evaluate(() => {
    for (const [type, clientY] of [["touchstart", 400], ["touchmove", 396], ["touchmove", 340], ["touchend", 340]] as const) document.body.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: [{ clientY }] }));
  });
  if (what === "typing in a field") await page.evaluate(() => {
    const field = document.querySelector("main")!.appendChild(document.createElement("input"));
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    field.remove();
  });
  await page.evaluate(() => { const w = window as unknown as W; w.scrolls = []; const own = window.scrollTo.bind(window); window.scrollTo = ((o: ScrollToOptions) => { w.scrolls.push({ at: 0, top: o.top ?? 0 }); own(o); }) as typeof window.scrollTo; });
  answer();
  await expect.poll(place).not.toBe("no plan");
  if (stays) {
    await quiet(page, { stillFor: 1500 });
    expect(await page.evaluate(() => (window as unknown as W).scrolls)).toEqual([]);
  } else await expect.poll(place).toBe("under the top bar");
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
  await quiet(page, { stillFor: 3000 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await ctx.close();
});
