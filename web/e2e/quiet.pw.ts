import { test } from "@playwright/test";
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
