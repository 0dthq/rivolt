import type { Page } from "@playwright/test";

// The slowed page: the build check runs a new or changed browser test once like this (E2E_SLOW=1). Every stubbed /api/ answer is late
// and Chromium's processor is slowed, which is what a busy runner does now and then. A test that waits for what the page shows passes;
// one that relies on an answer or a frame being quick fails here, on its own pull request, instead of one run in fifty on main.
const ANSWER_DELAY_MS = 700;
const CPU_SLOWDOWN = 4;

// `answers: false` leaves the stubbed answers on time (the processor is still slowed), for a spec that sets when each answer comes itself.
export async function slowPage(page: Page, { answers = true }: { answers?: boolean } = {}): Promise<void> {
  if (!process.env.E2E_SLOW) return;
  // Wraps page.route, so the routes a spec adds after stubApi are late too. The delay is on this side of the browser: a spec that controls the page's clock is not held up.
  const route = page.route.bind(page);
  if (answers) page.route = (url, handler, options) =>
    route(
      url,
      async (r, request) => {
        if (request.url().includes("/api/")) await new Promise((done) => setTimeout(done, ANSWER_DELAY_MS));
        return handler(r, request);
      },
      options,
    );
  if (page.context().browser()?.browserType().name() === "chromium") {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU_SLOWDOWN });
  }
}
