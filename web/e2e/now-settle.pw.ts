import { expect, test, type Page } from "@playwright/test";
import { SETTLE_MAX_MS } from "../src/lib/useSettled";
import { quiet } from "./settle";
import { stubApi, type StubOptions, VEHICLE_ID } from "./stub";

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
      // Nothing moves as long as the answers are in before the page stops waiting (4 s, lib/useSettled), so this says when they come:
      // staggered, and all of them well inside it on a slow runner too.
      await stubApi(page, { ...opts, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
      await page.route(/\/api\//, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const ms = (LATE.find(([re]) => re.test(path))?.[1] ?? 0) / 2;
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

// A slow connection: the reads run past the page's wait. The month is there when the wait ends or when its own figures are in,
// whichever is later, and what arrives after that moves it once.
for (const [truck, opts] of STATES.filter(([name]) => name === "parked" || name === "charging"))
test(`@webkit on a slow connection the month does not wait for the last read, and moves once at most (${truck})`, async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { ...opts, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  await page.route(/\/api\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    await new Promise((r) => setTimeout(r, 700 + (LATE.find(([re]) => re.test(path))?.[1] ?? 0)));
    await route.fallback();
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __m: { on?: number; seen?: number; tops: number[] } };
    w.__m = { tops: [] };
    setInterval(() => {
      if (document.documentElement.hasAttribute("data-settling")) w.__m.on ??= performance.now();
      const month = document.querySelector('[data-testid="now-month"]');
      if (!month || getComputedStyle(month).visibility === "hidden") return;
      w.__m.seen ??= performance.now();
      const top = Math.round(month.getBoundingClientRect().top + window.scrollY);
      if (w.__m.tops[w.__m.tops.length - 1] !== top) w.__m.tops.push(top);
    }, 25);
  });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
  await quiet(page);
  const { on = 0, seen = 0, tops } = await page.evaluate(() => (window as unknown as { __m: { on?: number; seen?: number; tops: number[] } }).__m);
  expect(on, "the page was never waited for").toBeGreaterThan(0);
  expect(seen - on, "the month waited past the end of the wait").toBeLessThan(5_000);
  expect(tops.length, `the month was seen at y ${tops}`).toBeLessThanOrEqual(2);
});

// The card and the sleep record can both answer after the page has stopped waiting. A note that was not in by then would push the month
// down under the card, so it goes below the month, and back under the card when the page next comes to the front.
for (const after of [300, 3_000])
  test(`@webkit a late card and a sleep note ${after} ms behind it: the month does not move, and the note is below it`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
    let release = () => {};
    const note = new Promise<void>((r) => (release = r));
    await page.route(/sleep-activity/, async (route) => {
      await note;
      await route.fallback();
    });
    await page.route(/\/api\/state\//, async (route) => {
      await new Promise((r) => setTimeout(r, 4_800));
      await route.fallback();
      setTimeout(release, after);
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __tops: number[] };
      w.__tops = [];
      setInterval(() => {
        const month = document.querySelector('[data-testid="now-month"]');
        if (!month || getComputedStyle(month).visibility === "hidden") return;
        const top = Math.round(month.getBoundingClientRect().top + window.scrollY);
        if (w.__tops[w.__tops.length - 1] !== top) w.__tops.push(top);
      }, 25);
    });
    await page.goto("/");
    await expect(page.getByTestId("now-parked-place")).toBeVisible({ timeout: 20_000 });
    await quiet(page);
    const tops = await page.evaluate(() => (window as unknown as { __tops: number[] }).__tops);
    expect(tops.length, `the month was seen at y ${tops}`).toBeLessThanOrEqual(2);
    const text = page.getByText("Not staying asleep:");
    await expect(text).toBeVisible();
    const month = page.getByTestId("now-month");
    expect((await text.boundingBox())!.y, "the note is below the month").toBeGreaterThan((await month.boundingBox())!.y);
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    // Read in one look in the page: moving the note puts a new element in its place, and a locator that found the old one measures nothing.
    const noteFirst = () =>
      page.evaluate(() => {
        const note = [...document.querySelectorAll('[role="status"]')].find((e) => e.textContent?.includes("Not staying asleep:"));
        const top = document.querySelector('[data-testid="now-month"]');
        return note && top ? note.getBoundingClientRect().top < top.getBoundingClientRect().top : null;
      });
    await expect.poll(noteFirst, "the note is back above the month").toBe(true);
  });

// Putting a note below the month is for the page's first load only: a later read, for another month, shows it under the card.
test("@webkit the sleep note comes back after stepping the month and back", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  let slow = false;
  await page.route(/sleep-activity/, async (route) => {
    if (slow) await new Promise((r) => setTimeout(r, 1_500));
    await route.fallback();
  });
  await page.goto("/");
  const text = page.getByText("Not staying asleep:");
  await expect(text).toBeVisible({ timeout: 20_000 });
  await quiet(page);
  slow = true;
  await page.getByRole("button", { name: "Previous period" }).click();
  await expect(text).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Next period" }).click();
  await expect(text).toBeVisible({ timeout: 10_000 });
});

// The same for the other truck: its card is in before its sleep record, and the note still comes.
test("@webkit the sleep note comes on switching to the other truck", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  await page.route(/\/api\/vehicles$/, (route) =>
    route.fulfill({ json: [VEHICLE_ID, "veh-sample-2"].map((id, i) => ({ id, vin: `SAMPLE000000000${i + 1}`, name: `Sample ${i + 1}`, model: "R1S", pack_kwh: 135 })) }),
  );
  // The second truck answers as the first does, its sleep record late.
  await page.route(/veh-sample-2/, async (route) => {
    const url = route.request().url();
    if (url.includes("sleep-activity")) await new Promise((r) => setTimeout(r, 1_500));
    await route.fallback({ url: url.replaceAll("veh-sample-2", VEHICLE_ID) });
  });
  await page.goto("/");
  const text = page.getByText("Not staying asleep:");
  await expect(text).toBeVisible({ timeout: 20_000 });
  await quiet(page);
  await page.getByLabel("Vehicle").selectOption("veh-sample-2");
  await expect(text).toBeHidden();
  await expect(text).toBeVisible({ timeout: 10_000 });
});

// The truck list answers after the page has stopped waiting, as the connection drops: the truck's state is never read, and the card says
// it can't reach the truck.
test("@webkit a card with no connection says so", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
  await page.route(/\/api\/vehicles$/, async (route) => {
    await new Promise((r) => setTimeout(r, SETTLE_MAX_MS + 1_000));
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await route.fallback();
  });
  await page.goto("/");
  await expect(page.getByText(/can't reach/)).toBeVisible({ timeout: 15_000 });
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
    const failed = new Set<string>();
    await page.route(read, async (route) => {
      // Each read fails once and its retry never answers: a page that waited for the retry would sit out the whole wait.
      if (how === "fails") {
        const url = route.request().url();
        if (failed.has(url)) return;
        failed.add(url);
        return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
      }
      if (how === "silent") return;
      await new Promise((r) => setTimeout(r, 10_000));
      await route.fallback();
    });
    await page.addInitScript(() => {
      const w = window as unknown as { __pending: { from?: number; to?: number; answered?: number; last?: number } };
      w.__pending = {};
      // When the last read got its first answer; asking again (a retry, a refresh) doesn't count. Stubbed answers leave no resource
      // timings in WebKit, so fetch says it.
      const real = window.fetch.bind(window);
      const seen = new Set<string>();
      window.fetch = (...args) =>
        real(...args).then((r) => {
          if (!seen.has(r.url)) w.__pending.last = performance.now();
          seen.add(r.url);
          return r;
        });
      setInterval(() => {
        const there = !!document.querySelector('[data-testid="now-month-pending"]');
        if (there) w.__pending.from ??= performance.now();
        else if (w.__pending.from !== undefined && w.__pending.to === undefined) {
          w.__pending.to = performance.now();
          w.__pending.answered = w.__pending.last;
        }
      }, 25);
    });
    await page.goto("/");
    if (how !== "fails") await expect(page.getByTestId("now-month-pending")).toBeVisible();
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: process.env.E2E_SLOW ? 14_000 : 9_000 });
    await expect(page.getByTestId("now-month-pending")).toHaveCount(0);
    // The sampler may not have run since the month came: wait for it to stamp the end.
    await page.waitForFunction(() => (window as unknown as { __pending: { to?: number } }).__pending.to !== undefined);
    const { from, to, answered = 0 } = await page.evaluate(() => (window as unknown as { __pending: { from?: number; to?: number; answered?: number } }).__pending);
    const held = from !== undefined && to !== undefined ? to - from : 0;
    // Measured from the last answer before the month came: how long the reads themselves took is the machine's business.
    if (how === "fails") {
      expect(answered, "no answer was seen").toBeGreaterThan(0);
      expect((to ?? 0) - answered, "a failed read is not waited for").toBeLessThan(3_000);
    }
    else {
      expect(held, "held for the set time, no longer").toBeGreaterThan(3_000);
      // Never past the end of the wait (lib/useSettled), give or take a busy page's timers.
      expect(held).toBeLessThan(6_000);
    }
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

// The first draw of an asleep truck, before /now has answered, is the one it keeps: a reading minutes old is normal for a truck that
// sleeps, and drawing it as old for one frame made the graph's room 52 px short. Read from the changes themselves, so a frame too short
// to sample still counts.
test("@webkit an asleep truck's graph room is not drawn short first", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "asleep", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  await page.route(/parked-series|\/now(\?|$)/, () => {});
  await page.addInitScript(() => {
    const w = window as unknown as { __was: string[] };
    w.__was = [];
    new MutationObserver((records) => {
      for (const r of records) if ((r.target as Element).closest('[data-testid="now-parked-pending"]')) w.__was.push(r.oldValue ?? "");
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });
  });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("now-parked-pending")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { __was: string[] }).__was)).toEqual([]);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// The sleep record alone says "woke up N times today" only for a server with no /now. While /now is still out, nothing is said from it:
// its own count for the last hours may be none, and the note would show and go.
test("@webkit no wake-up note from the sleep record while /now is out", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  let release = () => {};
  const late = new Promise<void>((r) => (release = r));
  await page.route(/\/now(\?|$)/, async (route) => {
    await late;
    await route.fallback();
  });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
  await quiet(page, { held: /\/now(\?|$)/ });
  const note = page.getByText(/woke up \d+ times/);
  await expect(note).toHaveCount(0);
  release();
  await quiet(page);
  await expect(note).toHaveCount(0);
});

// A server with no /now still gets the note from the sleep record.
test("@webkit the wake-up note comes from the sleep record when the server has no /now", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", designPreview: ["now_parked_graph"] });
  await page.goto("/");
  await expect(page.getByText(/woke up \d+ times today/)).toBeVisible({ timeout: 20_000 });
});

// The page stops waiting with a read still out: what the card measures then is not its height, and is not kept for the next load.
test("@webkit a card still waiting for its graph is not remembered as that tall", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  let release = () => {};
  const late = new Promise<void>((r) => (release = r));
  await page.route(/parked-series/, async (route) => {
    await late;
    await route.fallback();
  });
  const remembered = () => page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights"));
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
  await quiet(page, { held: /parked-series/ });
  expect(await remembered()).toBeNull();
  release();
  await expect.poll(remembered).not.toBeNull();
});

test("@webkit a parked truck with no graph to draw: its room is closed before the month shows", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  // ownTiming: the other reads are in well before the page stops waiting (4 s), on a slow runner too.
  await stubApi(page, { scenario: "parked", nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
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

// A read the graph waits for fails: it is asked once more, soon, and the page waits for that. Its room is given up or filled
// before the month shows, so nothing moves once it can be seen.
for (const [what, read] of [["open charge", /\/api\/charges(\?|$)/], ["samples", /\/api\/samples/]] as [string, RegExp][])
  for (const times of [Infinity, 1])
  test(`@webkit a ${what} read that fails ${times === 1 ? "once" : "every time"} moves nothing once it is seen`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    // ownTiming: the read and its retry are over before the page stops waiting (4 s), on a slow runner too.
    await stubApi(page, { scenario: "charging", chargeCase: charge, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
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
    // eslint-disable-next-line no-restricted-syntax -- the retries leave no sign on the page: time is all there is
    await page.waitForTimeout(9_000);
    const at = await page.evaluate(() => (window as unknown as { __at: Record<string, number[]> }).__at);
    for (const [name, tops] of Object.entries(at)) expect.soft(Math.max(...tops) - Math.min(...tops), `"${name}" moved`).toBeLessThanOrEqual(2);
  });

// The same read giving up after the page has stopped waiting, with the month already seen: the room stays, so nothing moves.
const DRIVING: Partial<StubOptions> = { scenario: "driving", designPreview: [], driveCase: { elapsedMin: 22, mph: () => 45, soc: (m) => 71 - m * 0.18 } };
// what, the read, the page, requests answered at once before the late one, then: its status, what the room says, the width.
const LATE_GIVE_UP: [string, RegExp, Partial<StubOptions>, number, number?, string?, number?][] = [
  ["open charge", /\/api\/charges\?limit=5/, { scenario: "charging", chargeCase: charge }, 1],
  ["samples", /\/api\/samples/, { scenario: "charging", chargeCase: charge }, 1],
  ["drive samples", /\/api\/samples/, DRIVING, 1],
  ["drive", /\/api\/live-drive\//, DRIVING, 0],
  ["no-drive", /\/api\/live-drive\//, DRIVING, 0, 204, "Nothing to graph yet."],
];
for (const [what, read, how, early, status = 500, says = "Couldn't load this graph.", width = 393] of LATE_GIVE_UP)
  test(`@webkit a ${what} read that gives up after the month is seen moves nothing`, async ({ page }) => {
    await page.setViewportSize({ width, height: width > 900 ? 900 : 659 });
    await stubApi(page, { designPreview: ["now_parked_graph"], ...how, nowEndpoint: true, ownTiming: true });
    let giveUp = () => {};
    const seen = new Promise<void>((r) => (giveUp = r));
    let asked = 0;
    await page.route(read, async (route) => {
      if (asked++ >= early) await seen;
      await route.fulfill({ status, contentType: "application/json", body: status === 204 ? "" : "{}" });
    });
    await page.goto("/");
    const month = page.getByTestId("now-month");
    await expect(month).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => asked, { timeout: 15_000 }).toBeGreaterThan(early);
    await quiet(page, { held: read });
    const before = await room(page);
    const answered = page.waitForResponse(read);
    giveUp();
    await answered;
    await expect(page.getByText(says)).toBeVisible();
    await quiet(page);
    // The sentence is in the middle of the kept room, across and down.
    const [kept, line] = await Promise.all([page.locator('[data-testid$="-failed"], [data-testid="now-drive-graph"]').boundingBox(), page.getByText(says).evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })]);
    expect(Math.abs(line.x - (kept!.x + kept!.width / 2)), "across").toBeLessThanOrEqual(4);
    expect(Math.abs(line.y - (kept!.y + kept!.height / 2)), "down").toBeLessThanOrEqual(kept!.height * 0.15);
    expect(moved(await room(page), before), "the graph's room moved").toBeLessThanOrEqual(2);
  });

// A charge graph already in its short form when the page is shown stays that way: keeping a room never makes one bigger. Read from the
// changes themselves, so a single frame counts.
for (const [what, status, body] of [["failed before the page is shown", 500, "{}"], ["answered with nothing yet", 200, "[]"]] as const)
  test(`@webkit a charge graph whose samples ${what} is not resized once seen`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "charging", chargeCase: charge, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
    await page.route(/\/api\/samples/, (route) => route.fulfill({ status, contentType: "application/json", body }));
    await page.addInitScript(() => {
      const w = window as unknown as { __tops: number[] };
      w.__tops = [];
      new MutationObserver(() => {
        const month = document.querySelector('[data-testid="now-month"]');
        if (!month || document.documentElement.hasAttribute("data-settling")) return;
        const top = Math.round(month.getBoundingClientRect().top + window.scrollY);
        if (!w.__tops.includes(top)) w.__tops.push(top);
      }).observe(document, { subtree: true, childList: true, attributes: true });
    });
    await page.goto("/");
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
    await quiet(page);
    const tops = await page.evaluate(() => (window as unknown as { __tops: number[] }).__tops);
    expect(tops.length, `the month was seen at y ${tops}`).toBe(1);
  });

// Where the month under the card is: a kept room, and the figures' room under a drive's graph, leave it where it was.
const room = async (page: Page) => [(await page.getByTestId("now-month").boundingBox())!.y];
const moved = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

// A graph already drawn keeps its room when a later read takes its data away.
const TAKEN_AWAY: [string, RegExp, Partial<StubOptions>, number, string, string][] = [
  ["charge", /\/api\/charges\?limit=5/, { scenario: "charging", chargeCase: charge }, 200, "[]", "now-charge-graph-pack"],
  ["drive", /\/api\/live-drive\//, DRIVING, 204, "", "now-drive-graph"],
  ["charge (no battery temperature)", /\/api\/charges\?limit=5/, { scenario: "charging", chargeCase: { ...charge, pack: () => null } }, 200, "[]", "now-charge-graph"],
];
for (const [what, read, how, status, body, drawn] of TAKEN_AWAY)
  test(`@webkit a drawn ${what} graph that loses its data keeps its room`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await page.clock.install({ time: new Date() });
    await stubApi(page, { designPreview: ["now_parked_graph"], ...how, nowEndpoint: true, ownTiming: true });
    let gone = false;
    await page.route(read, (route) => (gone ? route.fulfill({ status, contentType: "application/json", body }) : route.fallback()));
    await page.goto("/");
    const month = page.getByTestId("now-month");
    await expect(month).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId(drawn)).toBeVisible();
    await quiet(page);
    const before = await room(page);
    gone = true;
    await page.clock.fastForward("01:05");
    await expect(page.getByText("Nothing to graph yet.")).toBeVisible();
    await quiet(page);
    expect(moved(await room(page), before), "the graph's room moved").toBeLessThanOrEqual(2);
  });

// A drive read that has given up is not waited for again at its next refresh: the remembered height does not go on for it.
test("@webkit a drive read that keeps failing leaves the card's height alone at each refresh", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await page.clock.install({ time: new Date() });
  await stubApi(page, { ...DRIVING, nowEndpoint: true, ownTiming: true });
  let mode: "works" | "fails" | "silent" = "works";
  let asked = 0;
  await page.route(/\/api\/live-drive\//, async (route) => {
    asked++;
    if (mode === "works") return route.fallback();
    if (mode === "fails") return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("rivolt.nowCardHeights")), { timeout: 20_000 }).not.toBeNull();
  mode = "fails";
  await page.reload();
  const month = page.getByTestId("now-month");
  await expect(month).toBeVisible({ timeout: 20_000 });
  await quiet(page);
  const before = (await month.boundingBox())!.y;
  mode = "silent";
  const was = asked;
  await page.clock.fastForward("00:16");
  await expect.poll(() => asked).toBeGreaterThan(was);
  await quiet(page, { held: /\/api\/live-drive\//, stillFor: 500 }); // the render that follows the ask
  expect(Math.abs((await month.boundingBox())!.y - before), "the month section moved").toBeLessThanOrEqual(2);
});

// No graph to put in the room, however late that is known: the room goes and the map is back. The card changes height once.
for (const [what, status, parkedCase] of [["is empty", 200, "minutes"], ["fails", 500, "overnight"]] as const)
  test(`@webkit a parked series that ${what} after the month is up gives the map back`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "parked", parkedCase, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
    let answer = () => {};
    const seen = new Promise<void>((r) => (answer = r));
    await page.route(/parked-series/, async (route) => {
      await seen;
      if (status === 200) return route.fallback();
      await route.fulfill({ status, contentType: "application/json", body: "{}" });
    });
    await page.goto("/");
    // The page is shown with the graph's room held, and only then does the answer come.
    await expect(page.locator("html:not([data-settling]) [data-testid=now-parked-pending]")).toBeVisible({ timeout: 20_000 });
    answer();
    await expect(page.getByTestId("now-slot-map")).toBeVisible();
    await expect(page.getByText("Battery while parked")).toHaveCount(0);
    await expect(page.getByTestId("now-parked-graph")).toHaveCount(0);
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

test("@webkit a samples read that gave up takes no room again at the next refresh", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await page.clock.install({ time: new Date() });
  await stubApi(page, { scenario: "charging", chargeCase: charge, nowEndpoint: true, designPreview: ["now_parked_graph"] });
  let asked = 0;
  // Two failures, then silence: a refresh that is still out.
  await page.route(/\/api\/samples/, async (route) => {
    if (asked++ < 2) return route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  });
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => asked).toBe(2);
  await expect(page.getByTestId("now-charge-graph-pending")).toHaveCount(0);
  await page.clock.fastForward("01:05");
  await expect.poll(() => asked).toBeGreaterThan(2);
  await quiet(page, { held: /\/api\/samples/, stillFor: 500 }); // the render that follows the ask
  expect(await page.getByTestId("now-charge-graph-pending").count()).toBe(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

// The place keeps its words on one line, beside the temperature outside; a sky word with no room is out of sight, not on a second line.
for (const [width, height, sky] of [[375, 667, "thunder"], [393, 659, "partly_cloudy"], [1024, 768, "partly_cloudy"]] as const)
  test(`@webkit a parked truck far from home says the whole place on one line (${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", parkedPlace: "away", farKm: 1986, sky, nowEndpoint: true, designPreview: ["now_parked_graph"] });
    await page.goto("/");
    const place = page.getByTestId("now-parked-place").locator("span:not([aria-hidden])");
    await expect(place).toHaveText("1235 mi from home", { timeout: 15_000 });
    await expect(page.getByTestId("now-cond-outside")).toContainText("°F");
    await quiet(page);
    expect(await place.evaluate((e) => e.scrollWidth <= e.clientWidth), "the place is cut").toBe(true);
    const out = page.getByTestId("now-cond-outside");
    const [line, box, row, name] = await Promise.all([place.boundingBox(), out.boundingBox(), out.locator("xpath=..").boundingBox(), out.getByText("Outside").boundingBox()]);
    expect(Math.round(line!.height), "the place takes one line").toBeLessThanOrEqual(20);
    expect(Math.round(row!.height), "the line never grows").toBeLessThanOrEqual(20);
    expect(Math.abs(name!.y - line!.y), "beside it, not under").toBeLessThanOrEqual(2);
    expect(name!.x, "the temperature's name is cut").toBeGreaterThanOrEqual(box!.x - 0.5);
    // The sky word is on the line or wholly out of sight, never half of it.
    const word = await out.getByText(sky === "thunder" ? "Thunderstorms" : "Partly cloudy").boundingBox();
    expect(Math.abs(word!.y - line!.y) <= 5 || word!.y >= box!.y + box!.height - 0.5, "the sky word is half shown").toBe(true);
  });

// The box beside the place cuts a wrapped sky word; it must not cut the (i)'s tap target with it.
for (const side of [-18, 18])
  test(`@webkit the (i) beside the place opens the note from ${side < 0 ? "above" : "below"} its icon`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await stubApi(page, { scenario: "parked", parkedCase: "overnight", nowEndpoint: true, designPreview: ["now_parked_graph"] });
    await page.goto("/");
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 15_000 });
    await quiet(page);
    const btn = page.getByRole("button", { name: "About the outside temperature" });
    await btn.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await quiet(page);
    const box = (await btn.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + side);
    await expect(btn).toHaveAttribute("aria-expanded", "true");
  });

test("@webkit a drive with no answer from /now still says its figures", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await stubApi(page, { scenario: "driving", nowEndpoint: true });
  await page.route(/\/api\/vehicles\/[^/]+\/now(\?|$)/, () => {});
  await page.goto("/");
  // /now never answers, so the figures showing at all is the claim; how long the app takes to load is the machine's business.
  await expect(page.getByTestId("now-slot-figures")).toBeVisible({ timeout: 20_000 });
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

// The truck says it is charging before the charge is written: the graph's place says it is collecting, and the month under the card stays
// where it is when the record and its samples arrive.
for (const [what, pack] of [["with", () => 30], ["without", () => null]] as const)
  test(`@webkit a charge ${what} a battery temperature that gets its record late does not move what is under it`, async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 659 });
    await page.clock.install({ time: new Date() });
    await stubApi(page, { scenario: "charging", chargeCase: { ...charge, pack }, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
    let written = false;
    await page.route(/\/api\/charges\?limit=5/, (route) => (written ? route.fallback() : route.fulfill({ status: 200, contentType: "application/json", body: "[]" })));
    await page.goto("/");
    await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("now-charge-graph-collecting")).toBeVisible();
    await quiet(page);
    const before = await room(page);
    written = true;
    await page.clock.fastForward("01:05");
    await expect(page.getByTestId("now-charge-graph")).toBeVisible();
    await quiet(page);
    expect(moved(await room(page), before), "the month moved").toBeLessThanOrEqual(2);
  });

// An ordinary start: no record, then a record with too few samples, then a few minutes of samples at the same whole percent.
test("@webkit a charge that has not gained a percent yet draws its graph without moving what is under it", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await page.clock.install({ time: new Date() });
  await stubApi(page, { scenario: "charging", chargeCase: { elapsedMin: 3, soc: (m) => 33 + m * 0.136, kw: () => 11, pack: () => 30 }, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  let written = false;
  let sampled = false;
  await page.route(/\/api\/charges\?limit=5/, (route) => (written ? route.fallback() : route.fulfill({ status: 200, contentType: "application/json", body: "[]" })));
  await page.route(/\/api\/samples/, (route) => (sampled ? route.fallback() : route.fulfill({ status: 200, contentType: "application/json", body: "[]" })));
  await page.goto("/");
  await expect(page.getByTestId("now-month")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("now-charge-graph-collecting")).toBeVisible();
  await quiet(page);
  const before = await room(page);
  written = true;
  await page.clock.fastForward("01:05");
  await quiet(page);
  await expect(page.getByTestId("now-charge-graph-collecting")).toBeVisible();
  expect(moved(await room(page), before), "the month moved when the record arrived").toBeLessThanOrEqual(2);
  sampled = true;
  await page.clock.fastForward("01:05");
  await expect(page.getByTestId("now-charge-graph")).toBeVisible();
  await quiet(page);
  await expect(page.getByTestId("now-charge-graph")).not.toContainText("+");
  expect(moved(await room(page), before), "the month moved when the line arrived").toBeLessThanOrEqual(2);
});

test("@webkit a charge read that fails on load says so, not that it is collecting", async ({ page }) => {
  await stubApi(page, { scenario: "charging", chargeCase: charge, nowEndpoint: true, designPreview: ["now_parked_graph"], ownTiming: true });
  await page.route(/\/api\/charges\?limit=5/, (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
  await page.goto("/");
  await expect(page.getByTestId("now-charge-graph-failed")).toContainText("Couldn't load this graph.");
});
