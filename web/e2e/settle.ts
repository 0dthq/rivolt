import { expect, type Page, type Request, type Locator } from "@playwright/test";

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
// How many of the page's requests for the same address came after this one (a map worker's script is asked for once per worker).
const newer = new WeakMap<Request, () => number>();
export function watchRequests(page: Page): void {
  if (open.has(page)) return;
  const waiting = new Set<Request>();
  open.set(page, waiting);
  // How many of the page's workers run each script: a stopped worker's request for it is no longer waited for.
  // Queued ahead of the caller's goto, so every page it loads has it.
  void page.addInitScript(() => {
    const running = new Map<string, number>();
    Object.defineProperty(window, "__runningWorkers", { value: () => [...running] });
    window.Worker = class extends window.Worker {
      private script: string;
      private stopped = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        this.script = new URL(url, location.href).href;
        running.set(this.script, (running.get(this.script) ?? 0) + 1);
      }
      terminate(): void {
        if (!this.stopped) running.set(this.script, running.get(this.script)! - 1);
        this.stopped = true;
        super.terminate();
      }
    };
  });
  // A new page: what the old one was still waiting for is never answered, and a worker's requests do not even fail. The old
  // one goes on asking after the new page's answer has arrived, so they are forgotten when the new page takes over (nothing
  // of its own has been asked for yet). Not on every "framenavigated": a route change inside the page is one too.
  let leaving = false;
  const asked = new Map<string, number>(); // how often the page has asked for each address
  page.on("response", (res) => {
    const r = res.request();
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) leaving = true;
  });
  page.on("framenavigated", (frame) => {
    if (!leaving || frame !== page.mainFrame()) return;
    leaving = false;
    waiting.clear();
    asked.clear();
  });
  page.on("request", (r) => {
    const url = r.url();
    const nth = (asked.get(url) ?? 0) + 1;
    asked.set(url, nth);
    newer.set(r, () => asked.get(url)! - nth);
    if (r.resourceType() !== "eventsource") waiting.add(r); // a stream stays open for as long as the page does
  });
  page.on("requestfinished", (r) => waiting.delete(r));
  page.on("requestfailed", (r) => waiting.delete(r));
}

// Resolves when the page has nothing left to do: every request is answered, no fade or movement is running and nothing on
// the page has changed for a few looks in a row. It stands where a test used to sleep for a while, before a picture, a
// measurement or a check that something did not appear. It does not see a timer that has not fired: a check of what a timer
// must not do sets the page's clock and runs it (page.clock), or, where the page has to run in real time (a gliding sheet, a
// scroll), asks for the page to stay unchanged `stillFor` that long: a change starts the count again. Asked from here, so it also works under an installed clock.
export async function quiet(page: Page, { held, loops, stillFor = 0 }: { held?: RegExp; loops?: string; stillFor?: number } = {}): Promise<void> {
  const waiting = open.get(page);
  if (!waiting) throw new Error("quiet(page) needs watchRequests(page) before the first request (stubApi does it)");
  let last: string[] = [];
  let same = 0;
  let since = Date.now();
  let why = "no look was taken";
  try {
    await expect
      .poll(
        async () => {
          // A page that navigates during a look throws here: look again.
          const now = await page.evaluate((loops) => {
            const name = (el: Element | null | undefined) => (el ? `${el.tagName.toLowerCase()} "${el.getAttribute("class")?.slice(0, 60) ?? ""}"` : "?");
            // An animation that follows the scroll position has no end of its own: what it moves is seen by the boxes below.
            const running = document.getAnimations().filter((a) => a.playState === "running" && a.timeline === document.timeline);
            const target = (a: Animation) => (a.effect as KeyframeEffect | null)?.target;
            // What never stops (a spinner, a pulse) is not waited for, and neither is anything inside it.
            // Nor what a script redraws for ever, which the caller names (`loops`): it cannot be told from here.
            const scripted = loops ? [...document.querySelectorAll(loops)] : [];
            const forever = [...running.filter((a) => a.effect?.getTiming().iterations === Infinity).map(target), ...scripted];
            const moving = running.filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => name(target(a)));
            const boxes = [...document.querySelectorAll("body *")]
              .filter((el) => !forever.some((f) => f?.contains(el)))
              .map((el) => {
                const r = el.getBoundingClientRect();
                return `${name(el)} at ${Math.round(r.top)},${Math.round(r.left)} ${Math.round(r.width)}x${Math.round(r.height)}`;
              });
            // A lazy part of the page is still to come: React holds it back behind its placeholder for 300 ms after the last request.
            const loading = document.querySelector("[data-suspense]") ? "loading: a lazy part of the page" : "";
            return [`moving: ${moving.join("; ")}`, loading, `scroll: ${window.scrollX},${window.scrollY}`, `text: ${scripted.reduce((text, el) => text.replace(el.textContent ?? "", ""), document.body.textContent ?? "")}`, ...boxes];
          }, loops).catch((e: Error) => e);
          if (now instanceof Error) {
            why = now.message;
            same = 0;
            return false;
          }
          // A worker stopped while its script was on the way: that request is never reported as finished or failed. Of the requests
          // for one script, only the newest, one for each worker still running, are still to be answered (the map is left and
          // come back to, and the later request may have been answered already).
          const running = new Map(await page.evaluate(() => (window as unknown as { __runningWorkers?: () => [string, number][] }).__runningWorkers?.() ?? []).catch(() => [] as [string, number][]));
          const changed = now.findIndex((line, i) => line !== last[i]);
          const still = changed < 0 && now.length === last.length;
          const asked = [...waiting].filter((r) => {
            const workers = running.get(r.url());
            return workers === undefined || (newer.get(r)?.() ?? 0) < workers;
          });
          const unanswered = asked.filter((r) => !held?.test(r.url()));
          const holding = unanswered.length < asked.length; // the test keeps a part of the page back on purpose
          if (unanswered.length) why = `unanswered: ${unanswered.map((r) => r.url()).join(" ")}`;
          else if (now[0] !== "moving: ") why = now[0];
          else if (now[1] && !holding) why = now[1];
          else if (!still && last.length) why = `changed: ${String(last[changed]).slice(0, 200)} -> ${String(now[changed]).slice(0, 200)}`;
          same = !unanswered.length && still && now[0] === "moving: " && (!now[1] || holding) ? same + 1 : 0;
          if (!same) since = Date.now();
          last = now;
          return same >= 3 && Date.now() - since >= stillFor;
        },
        // A limit, not a wait: a page that is quiet returns at once. On a loaded WebKit runner with a map a look takes
        // half a second and the map's controls are still fading in after 5 s.
        { intervals: [50, 100], timeout: (process.env.E2E_SLOW ? 20_000 : 15_000) + stillFor },
      )
      .toBe(true);
  } catch {
    throw new Error(`the page never went quiet. Last seen ${why}`);
  }
}

// The target's picture once the page is quiet and the picture has stopped changing: a map draws inside its canvas,
// where quiet() cannot look.
export async function stillPicture(page: Page, target: Locator, options: { held?: RegExp } = {}): Promise<Buffer> {
  await quiet(page, options);
  let last = await target.screenshot({ animations: "disabled" });
  let same = 0;
  await expect
    .poll(
      async () => {
        const now = await target.screenshot({ animations: "disabled" });
        same = now.equals(last) ? same + 1 : 0;
        last = now;
        return same >= 2;
      },
      { message: "the picture never stopped changing", intervals: [250], timeout: process.env.E2E_SLOW ? 30_000 : 10_000 },
    )
    .toBe(true);
  return last;
}
