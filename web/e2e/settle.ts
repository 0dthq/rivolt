import { expect, type Page, type Request } from "@playwright/test";

// Resolves when the page has stopped moving: the scroll position and the boxes of everything matching `selectors` (and every
// map marker on the page) are the same for `frames` animation frames in a row. A fixed wait is a guess at how long a
// smooth scroll and a map fit take; on a slow WebKit runner it was too short now and then. Fails after `timeoutMs`.
export async function settled(page: Page, selectors: string[], { frames = 8, timeoutMs = 10_000 } = {}): Promise<void> {
  await page.evaluate(
    ({ selectors, frames, timeoutMs }) =>
      new Promise<void>((resolve, reject) => {
        const started = performance.now();
        let last = "";
        let same = 0;
        const snapshot = () => {
          const boxes = [...selectors.flatMap((s) => [...document.querySelectorAll(s)]), ...document.querySelectorAll(".maplibregl-marker")].map((el) => {
            const r = el.getBoundingClientRect();
            return `${Math.round(r.top * 10)},${Math.round(r.left * 10)},${Math.round(r.width * 10)},${Math.round(r.height * 10)}`;
          });
          return `${window.scrollY}|${boxes.join(";")}`;
        };
        const tick = () => {
          const now = snapshot();
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= frames) return resolve();
          if (performance.now() - started > timeoutMs) return reject(new Error("the page never stopped moving"));
          requestAnimationFrame(tick);
        };
        tick();
      }),
    { selectors, frames, timeoutMs },
  );
}

// Resolves when no CSS transition is running or about to: a colour or a box read after it is the one the person ends up
// with. Asked every animation frame, so it also lets WebKit on a loaded runner advance a fade it had not drawn yet.
export async function faded(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState === "finished"));
}

// The page's requests still unanswered. stubApi starts the count, so every spec that stubs the API has it.
const open = new WeakMap<Page, Set<Request>>();
export function watchRequests(page: Page): void {
  if (open.has(page)) return;
  const waiting = new Set<Request>();
  open.set(page, waiting);
  page.on("request", (r) => {
    if (r.resourceType() !== "eventsource") waiting.add(r); // a stream stays open for as long as the page does
  });
  page.on("requestfinished", (r) => waiting.delete(r));
  page.on("requestfailed", (r) => waiting.delete(r));
}

// Resolves when the page has nothing left to do: every request is answered, no fade or movement is running and nothing on
// the page has changed for a few looks in a row. It stands where a test used to sleep for a while, before a picture, a
// measurement or a check that something did not appear. It does not see a timer that has not fired: a check of what a timer
// must not do sets the page's clock and runs it (page.clock). Asked from here, so it also works under an installed clock.
export async function quiet(page: Page): Promise<void> {
  const waiting = open.get(page);
  if (!waiting) throw new Error("quiet(page) needs watchRequests(page) before the first request (stubApi does it)");
  let last = "";
  let same = 0;
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => {
          const moving = document.getAnimations().filter((a) => a.playState === "running" && a.effect?.getTiming().iterations !== Infinity).length;
          const boxes = [...document.querySelectorAll("body *")].map((el) => {
            const r = el.getBoundingClientRect();
            return `${Math.round(r.top)},${Math.round(r.left)},${Math.round(r.width)},${Math.round(r.height)}`;
          });
          return `${moving}|${window.scrollX},${window.scrollY}|${document.body.textContent}|${boxes.join(";")}`;
        });
        same = !waiting.size && now === last && now.startsWith("0|") ? same + 1 : 0;
        last = now;
        return same >= 3;
      },
      { intervals: [50, 100], message: `the page never went quiet (${waiting.size} requests unanswered)` },
    )
    .toBe(true);
}
