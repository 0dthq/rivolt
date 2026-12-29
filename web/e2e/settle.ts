import type { Page } from "@playwright/test";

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

// Resolves when the page wears the asked theme and no colour transition is running: what an accessibility check reads is then what a person sees.
// The app switches to light after it loads on a device that has not shown it before, and controls with transition-colors fade across for 150 ms;
// a busy headless WebKit draws no frame on its own, so a fixed wait can end with the fade not begun (dark text measured on the light page).
export async function themed(page: Page, theme: "light" | "dark"): Promise<void> {
  await page.waitForFunction(
    (light) => (document.documentElement.getAttribute("data-theme") === "light") === light && !document.getAnimations().some((a) => a instanceof CSSTransition),
    theme === "light",
    { timeout: 10_000 },
  );
}
