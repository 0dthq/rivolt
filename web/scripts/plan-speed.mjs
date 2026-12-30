// How long the planner takes on a phone, one build against another: from the tap on Plan trip to the plan on screen, and to the road line on the map.
//
//   PLAN_SPEED_ACCOUNT=<Keychain item of a preview QA account> node scripts/plan-speed.mjs <dist-before> <dist-after>
//
// Each build's files are served from disk as preview.rivolt.dev, with a phone's delay added; every /api/ request goes to preview itself. So the two
// builds meet the same server, database and route server. A minute or two. It plans for real (some 14 plans): ask whoever runs the preview checks first.
// Figures are only comparable within one run.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { accessRoute } from "../../ops/release/qa-gate/sim.mjs";

const BASE = "https://preview.rivolt.dev";
const ROUNDS = Number(process.env.PLAN_SPEED_ROUNDS || 3);
const [before, after] = process.argv.slice(2).map((d) => d && resolve(d));
const account = process.env.PLAN_SPEED_ACCOUNT;
if (!before || !after || !account) {
  console.error("usage: PLAN_SPEED_ACCOUNT=<keychain item> node scripts/plan-speed.mjs <dist-before> <dist-after>");
  process.exit(2);
}
// The phone's network for the page's own files: each answer waits this long, plus its size at this rate.
const DELAY_MS = 100;
const BYTES_PER_MS = 1500;
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };

const at = (label, lat, lon) => ({ label, lat, lon });
const TRIPS = [
  { name: "short", inputs: { origin: at("Chicago, IL", 41.88, -87.63), destination: at("Milwaukee, WI", 43.04, -87.91), extra_stops: [], overnight_flags: [] } },
  { name: "long", inputs: { origin: at("Chicago, IL", 41.88, -87.63), destination: at("Omaha, NE", 41.26, -95.93), extra_stops: [], overnight_flags: [] } },
];

const keychain = (...args) => execFileSync("security", ["find-generic-password", "-s", ...args], { encoding: "utf8" });
const userOf = (item) => /"acct"<blob>="([^"]*)"/.exec(keychain(item))[1];
const token = { "CF-Access-Client-Id": userOf("rivolt.qa-access-preview"), "CF-Access-Client-Secret": keychain("rivolt.qa-access-preview", "-w").trim() };
const browser = await chromium.launch();

async function context(options, dist) {
  const ctx = await browser.newContext({ timezoneId: "America/Chicago", serviceWorkers: "block", ...options });
  const through = accessRoute(BASE, token, (cookies) => ctx.addCookies(cookies));
  await ctx.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (!dist || url.origin !== BASE || url.pathname.startsWith("/api/") || url.pathname.startsWith("/self-service/")) return through(route);
    let file = join(dist, url.pathname);
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) file = join(dist, "index.html");
    const body = readFileSync(file);
    await new Promise((done) => setTimeout(done, DELAY_MS + body.length / BYTES_PER_MS));
    await route.fulfill({ body, contentType: TYPES[extname(file)] || "application/octet-stream" });
  });
  return ctx;
}

async function signIn() {
  const ctx = await context({});
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded" });
  const email = page.locator("input[autocomplete=username]");
  const choose = page.getByRole("button", { name: /Continue with Email/ });
  await email.or(choose).first().waitFor({ timeout: 30_000 });
  if (!(await email.isVisible())) await choose.click();
  await email.fill(userOf(account));
  await page.locator("input[autocomplete=current-password]").fill(keychain(account, "-w").trim());
  await page.locator("button[type=submit]").click();
  await page.waitForURL((url) => !/login|auth/.test(url.pathname), { timeout: 30_000 });
  const state = await ctx.storageState(); // held in memory only
  await ctx.close();
  return state;
}

async function once(state, dist, trip) {
  const ctx = await context({ storageState: state, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true }, dist);
  try {
    const page = await ctx.newPage();
    await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
    // The fixed trip stands in for the account's saved trips: nothing is saved.
    await page.route("**/api/trips/saved", (r) => r.fulfill({ json: [{ id: "speed", name: "Speed trip", inputs: trip.inputs, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" }] }));
    let start = 0;
    let routed = 0; // when an asked-for road line arrived (a build that does not take the plan's own)
    page.on("requestfinished", (r) => { if (r.url().includes("/api/maps/valhalla/route")) routed = Date.now() - start; });
    await page.goto(`${BASE}/trips/plan`, { waitUntil: "domcontentloaded" });
    await page.getByRole("tab", { name: "Saved" }).click();
    await page.getByRole("button", { name: /Speed trip/ }).click();
    const go = page.getByRole("button", { name: "Plan trip" });
    await go.waitFor();
    await page.waitForTimeout(1500); // a person reads the form
    start = Date.now();
    await go.click();
    await page.locator("[data-plan-area='map']:not([data-empty])").first().waitFor({ timeout: 40_000 });
    const answer = Date.now() - start;
    await page.locator("[data-map-drawn]:not([data-map-drawn='0'])").first().waitFor({ timeout: 40_000 });
    const drawn = Date.now() - start;
    await page.waitForTimeout(2000); // a road line asked for after the map is up
    return { answer, line: Math.max(drawn, routed) };
  } finally {
    await ctx.close();
  }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
try {
  const state = await signIn();
  const got = {};
  for (const trip of TRIPS) {
    await once(state, after, trip); // not counted: the first plan of a trip asks Rivian, the rest are answered from the leg cache
    for (let round = 0; round < ROUNDS; round++) {
      // Each round runs both builds, taking turns at going first.
      for (const [build, dist] of round % 2 ? [["after", after], ["before", before]] : [["before", before], ["after", after]]) {
        (got[`${trip.name} ${build}`] ??= []).push(await once(state, dist, trip));
      }
    }
  }
  console.log("median ms from the tap (rounds: " + ROUNDS + ")");
  for (const [key, runs] of Object.entries(got)) {
    const of = (k) => `${median(runs.map((r) => r[k]))} (${runs.map((r) => r[k]).sort((a, b) => a - b).join(" ")})`;
    console.log(`${key.padEnd(14)} plan on screen ${of("answer")}   road line ${of("line")}`);
  }
} finally {
  await browser.close();
}
