import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

// On a developer's Mac: stop before building or testing against packages the lockfile does not name (scripts/web-deps.mjs). CI installs its own.
if (process.platform === "darwin" && !process.env.CI) execFileSync(process.execPath, [fileURLToPath(new URL("./scripts/web-deps.mjs", import.meta.url)), "check"], { stdio: "inherit" });

// Several worktrees can run the harness at once; each needs its own
// preview port, or one run silently tests another worktree's build.
const PORT = Number(process.env.E2E_PORT || 4173);
// E2E_LIVE_URL points the run at a deployed site (the rc smoke against preview, scripts/rc-smoke.sh): no local
// server, and stubApi (e2e/stub.ts) stubs nothing, so the specs meet the real backend. Only specs that hold against real data
// belong in that run (web/e2e/rc-smoke-live.pw.ts).
const LIVE = process.env.E2E_LIVE_URL || "";

// Dark is the main colour scheme. Pull requests run the dark test of each light/dark pair only; main and the nightly
// run run both. Two passes over the same config (scripts/e2e-dark-only.sh):
//   E2E_LIST_TITLES=<file>: `playwright test --list` records every test's grep title ("<project> <file> <titles> <tags>").
//   E2E_DARK_ONLY=<file>:   a test whose title says light is left out when the same title with dark is in <file>.
// A light test with no dark twin (a light-only check) still runs. Playwright calls a project's grepInvert with each
// test's grep title, so a RegExp whose test() does the lookup filters on the whole suite without a tag on every test.
const swapScheme = (v: string) => v.replace(/\b(light|Light|LIGHT)\b/g, (m) => ({ light: "dark", Light: "Dark", LIGHT: "DARK" })[m] as string);
class TitleRecorder extends RegExp {
  file = "";
  test(v: string) {
    fs.appendFileSync(this.file, v + "\n");
    return false;
  }
}
class LightTwin extends RegExp {
  titles = new Set<string>();
  test(v: string) {
    if (!/\b(light|Light|LIGHT)\b/.test(v)) return false;
    return this.titles.has(swapScheme(v));
  }
}
function themeFilter(): RegExp | undefined {
  if (process.env.E2E_LIST_TITLES) {
    const r = new TitleRecorder("record");
    r.file = process.env.E2E_LIST_TITLES;
    return r;
  }
  if (process.env.E2E_DARK_ONLY) {
    const r = new LightTwin("light");
    r.titles = new Set(fs.readFileSync(process.env.E2E_DARK_ONLY, "utf8").split("\n").filter(Boolean));
    return r;
  }
  return undefined;
}
const grepInvert = themeFilter();

// Smoke + screenshot harness. Serves the built SPA with `vite preview`
// and stubs every /api/* call in the specs (see e2e/stub.ts), so it
// needs no backend and no real data. Chromium only.
export default defineConfig({
  testDir: "./e2e",
  // On a laptop: stop when the build is older than the sources (e2e/global-setup.ts).
  globalSetup: "./e2e/global-setup.ts",
  testMatch: "**/*.pw.ts",
  fullyParallel: true,
  // The slowed run (e2e/slow.ts) answers late on a slowed processor: give expect longer there, so it finds reads made too early, not slowness.
  expect: { timeout: process.env.E2E_SLOW ? 20_000 : 5_000 },
  // CI: one retry (a flaky pass shows as "flaky" in the report and the job summary), E2E_WORKERS
  // workers per shard (default four, the runner's four vCPUs; on a laptop E2E_WORKERS counts too), an HTML report to upload next to the
  // screenshots, and a JSON report (e2e-results/results.json) for the job summary's flaky count and
  // the per-spec timings that balance the shards (scripts/e2e-timings.mjs, scripts/e2e-shard.mjs).
  retries: process.env.CI ? 1 : 0,
  workers: Number(process.env.E2E_WORKERS) || (process.env.CI ? 4 : undefined),
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }], ["json", { outputFile: "e2e-results/results.json" }],
        ["./e2e/ctrf-reporter.ts", { outputDir: "e2e-results", outputFile: "ctrf.json" }]]
    : [["list"]],
  outputDir: "./e2e/__results__",
  use: {
    baseURL: LIVE || `http://127.0.0.1:${PORT}`,
    // CI keeps a screenshot of every failed attempt, and a light trace of every failed attempt and of its retry in e2e/__results__ (uploaded with the
    // report): the first, red try is the one that says what was slow or missing, and the green retry is there to compare. A green test leaves
    // neither. The trace holds the actions with their call logs and the console; no DOM snapshots (so no network either), screen recording or
    // sources. Measured Dec 30, one machine per comparison: a full trace of every run makes a shard about 28% slower, one without the screen recording 10%,
    // this one 3% (8 comparisons).
    ...(process.env.CI ? { trace: { mode: "retain-on-failure-and-retries" as const, screenshots: false, snapshots: false, sources: false }, screenshot: "only-on-failure" as const } : {}),
  },
  // Chromium runs everything. WebKit (the engine behind iPhone Safari, where
  // users are) runs the phone specs only, and only where it is installed:
  // CI sets E2E_WEBKIT=1; a laptop without the WebKit download is not asked
  // to run it. Select one with --project=chromium|webkit.
  projects: [
    { name: "chromium", use: { browserName: "chromium" }, ...(grepInvert ? { grepInvert } : {}) },
    // WebKit draws the maps in software, four at a time on four vCPUs, and GitHub's machines differ: the same shard has run at
    // half the speed of the run before (run 52681434703). So its limits are longer. A limit is not a wait: a passing test takes
    // no longer for it.
    ...(process.env.E2E_WEBKIT ? [{
      name: "webkit", use: { browserName: "webkit" as const }, grep: /iphone|phone|@webkit/i, ...(grepInvert ? { grepInvert } : {}),
      timeout: 60_000, expect: { timeout: process.env.E2E_SLOW ? 20_000 : 15_000 },
    }] : []),
  ],
  webServer: LIVE ? undefined : {
    command: `npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
