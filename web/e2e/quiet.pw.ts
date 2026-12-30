import { expect, test } from "@playwright/test";
import { quiet, watchRequests } from "./settle";

test("quiet() does not wait for a map worker that was stopped while its script was on the way", async ({ page }) => {
  watchRequests(page);
  await page.route("http://quiet.test/**", async (route) => {
    if (!route.request().url().endsWith(".mjs")) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>here" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.fulfill({ contentType: "text/javascript", body: "" }).catch(() => {});
  });
  await page.goto("http://quiet.test/");
  const asked = page.waitForRequest(/maplibre-gl-worker-/);
  await page.evaluate(() => {
    (window as unknown as { worker: Worker }).worker = new Worker("/assets/maplibre-gl-worker-abc123.mjs", { type: "module" });
  });
  await asked;
  await page.evaluate(() => (window as unknown as { worker: Worker }).worker.terminate());
  await quiet(page);
});

// The map is left and come back to before its worker's script has arrived: the first request is never reported, and a second worker
// of the same script is running by then (fast-lists.pw.ts: Now, Activity, Now).
test("quiet() does not wait for a stopped worker's script when another worker of the same script has started since", async ({ page }) => {
  watchRequests(page);
  let scripts = 0;
  await page.route("http://quiet.test/**", async (route) => {
    if (!route.request().url().endsWith(".mjs")) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>here" });
    if (++scripts === 1) return; // still on the way when its worker is stopped, and nothing ever says how it ended
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.goto("http://quiet.test/");
  const start = () => (window as unknown as { worker: Worker }).worker = new Worker("/assets/maplibre-gl-worker-abc123.mjs", { type: "module" });
  const asked = page.waitForRequest(/maplibre-gl-worker-/);
  await page.evaluate(start);
  await asked;
  await page.evaluate(() => (window as unknown as { worker: Worker }).worker.terminate());
  await page.evaluate(start);
  await quiet(page);
});

// The leaving page goes on asking after the reload's answer has arrived (a retry's timer: vehicles/owned in now-skeleton.pw.ts),
// and that request is never reported as finished or failed. The gap between the answer and the new page taking over is a few
// milliseconds, so the order is replayed here instead of aimed at.
// Two workers of one script: the newer one is answered and stopped, the older one is still running and its script still on the way.
test("quiet() waits for a running worker's script when a newer worker of the same script was stopped", async ({ page }) => {
  watchRequests(page);
  let scripts = 0;
  let answered = false;
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route("http://quiet.test/**", async (route) => {
    if (!route.request().url().endsWith(".mjs")) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>here" });
    if (++scripts === 1) {
      await held;
      answered = true;
    }
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.goto("http://quiet.test/");
  const start = () => {
    const w = window as unknown as { workers?: Worker[] };
    (w.workers ??= []).push(new Worker("/assets/maplibre-gl-worker-abc123.mjs", { type: "module" }));
  };
  const first = page.waitForRequest(/maplibre-gl-worker-/);
  await page.evaluate(start);
  await first;
  const second = page.waitForEvent("requestfinished", (r) => /maplibre-gl-worker-/.test(r.url()));
  await page.evaluate(start);
  await second;
  await page.evaluate(() => (window as unknown as { workers: Worker[] }).workers[1].terminate());
  setTimeout(answer, 1000);
  await quiet(page);
  expect(answered, "quiet() returned while a running worker's script was still on the way").toBe(true);
});

// maplibre starts up to three workers. Safari is where that happens, so this one runs in WebKit too.
test("quiet() does not wait for three stopped workers' scripts when three newer ones are running @webkit", async ({ page }) => {
  watchRequests(page);
  let hold = true;
  await page.route("http://quiet.test/**", async (route) => {
    if (!route.request().url().endsWith(".mjs")) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>here" });
    if (!hold) await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.goto("http://quiet.test/");
  let asked = 0;
  page.on("request", (r) => { if (r.url().endsWith(".mjs")) asked++; });
  const three = () => {
    const w = window as unknown as { workers?: Worker[] };
    for (let i = 0; i < 3; i++) (w.workers ??= []).push(new Worker("/assets/maplibre-gl-worker-abc123.mjs", { type: "module" }));
  };
  await page.evaluate(three);
  await expect.poll(() => asked).toBe(3);
  await page.evaluate(() => (window as unknown as { workers: Worker[] }).workers.forEach((w) => w.terminate()));
  hold = false;
  await page.evaluate(three);
  await expect.poll(() => asked).toBe(6);
  await quiet(page);
});

test("quiet() forgets what the leaving page asked after the reload's answer arrived", async ({ page }) => {
  watchRequests(page);
  await page.setContent("<body>here</body>");
  const events = page as unknown as { emit(name: string, arg: unknown): void };
  const navigation = { isNavigationRequest: () => true, frame: () => page.mainFrame() };
  events.emit("response", { request: () => navigation });
  events.emit("request", { resourceType: () => "fetch", url: () => "http://quiet.test/api/vehicles/owned" });
  events.emit("framenavigated", page.mainFrame());
  await quiet(page);
});

test("quiet() waits for the script of a map worker that is still running", async ({ page }) => {
  watchRequests(page);
  let answered = false;
  await page.route("http://quiet.test/**", async (route) => {
    if (!route.request().url().endsWith(".mjs")) return route.fulfill({ contentType: "text/html", body: "<!doctype html><body>here" });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    answered = true;
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.goto("http://quiet.test/");
  const asked = page.waitForRequest(/maplibre-gl-worker-/);
  await page.evaluate(() => {
    (window as unknown as { worker: Worker }).worker = new Worker("/assets/maplibre-gl-worker-abc123.mjs", { type: "module" });
  });
  await asked;
  await quiet(page);
  expect(answered, "quiet() returned while the worker's script was still on the way").toBe(true);
});
