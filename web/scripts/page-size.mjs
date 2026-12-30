// What a first visit to each main page loads, gzipped, and whether a change made one page much heavier.
//   node scripts/page-size.mjs DIST                          prints each page's size
//   node scripts/page-size.mjs DIST --base OTHER --step KB   also fails when a page is more than KB over the same page in OTHER
// A page's first visit: what index.html loads, the page's own chunks, every chunk those import statically, and the stylesheets named like
// them. What a page only asks for later with import() is not counted. There is no fixed limit per page: the totals are bundle-total.mjs's.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chunkEdges } from "./bundle-total.mjs";

// Each page and the chunks a visit to it starts from.
export const PAGES = {
  Now: ["HomePage"],
  Activity: ["ActivityPage"],
  Money: ["MoneyPage"],
  Plan: ["TripPlanPage"],
  Truck: ["TruckPage"],
  Settings: ["SettingsPage"],
  Demo: ["DemoLayout", "DemoPage", "HomePage"],
};

// A file's name without the build's hash, so that it can be found again in another build.
export const plain = (f) => f.replace(/-[\w-]{8}(\.\w+)$/, "$1");

// pageSizes returns { page: { kb, files: { plain name: kb } } }. A page whose chunk is not in the build is left out.
export function pageSizes(dist) {
  const dir = join(dist, "assets");
  const all = readdirSync(dir);
  const have = new Set(all);
  const read = (f) => readFileSync(join(dir, f));
  const html = readFileSync(join(dist, "index.html"), "utf8");
  const entry = [...html.matchAll(/(?:src|href)="\/assets\/([^"]+\.(?:js|mjs|css))"/g)].map((m) => m[1]);
  const out = {};
  for (const [page, roots] of Object.entries(PAGES)) {
    const own = roots.map((r) => all.filter((f) => plain(f) === `${r}.js`));
    if (own.some((found) => found.length === 0)) continue;
    const seen = new Set();
    const queue = [...entry, ...own.flat()];
    while (queue.length) {
      const f = queue.pop();
      if (seen.has(f) || !have.has(f)) continue;
      seen.add(f);
      if (!/\.m?js$/.test(f)) continue;
      queue.push(...chunkEdges(read(f).toString("utf8")).stat);
      queue.push(...all.filter((c) => c.endsWith(".css") && plain(c) === plain(f).replace(/\.m?js$/, ".css")));
    }
    const files = {};
    for (const f of seen) files[plain(f)] = (files[plain(f)] ?? 0) + gzipSync(read(f), { level: 9 }).length / 1024;
    out[page] = { kb: Object.values(files).reduce((a, b) => a + b, 0), files };
  }
  return out;
}

// The file behind a page's growth: the biggest one the base did not have, and the one that grew most when that is more (a tiny new
// file must not hide it).
export function culprit(now, base) {
  const most = (list) => list.sort((a, b) => b[1] - a[1])[0];
  const added = most(Object.entries(now).filter(([name]) => !(name in base)));
  const grown = most(Object.entries(now).filter(([name]) => name in base).map(([n, v]) => [n, v - base[n]]));
  const said = [added ? `biggest new file: ${added[0]} (${added[1].toFixed(1)} KB)` : "no new file"];
  if (grown && (!added || grown[1] > added[1])) said.push(`the one that grew most: ${grown[0]} (+${grown[1].toFixed(1)} KB)`);
  return said.join("; ");
}

// run is the command: it prints to out and err and returns the exit code (0 pass, 1 a page grew too much or could not be measured, 2 a bad argument).
export function run(args, out = console.log, err = console.error) {
  const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  const dist = args[0];
  const baseDir = at("--base");
  const step = Number(at("--step"));
  if (!dist || dist.startsWith("--") || (baseDir !== undefined && !(step > 0))) {
    err("usage: page-size.mjs DIST [--base OTHER --step KB]");
    return 2;
  }
  const now = pageSizes(dist);
  const base = baseDir === undefined ? {} : pageSizes(baseDir);
  const lines = [];
  const over = [];
  for (const page of Object.keys(PAGES)) {
    // A page that can't be found is a renamed chunk: saying nothing would switch its check off.
    if (!now[page]) {
      over.push(`${page}: no ${PAGES[page].join(", ")} chunk in the build; update PAGES in scripts/page-size.mjs`);
      continue;
    }
    const delta = base[page] ? now[page].kb - base[page].kb : null;
    lines.push(`${page}: ${now[page].kb.toFixed(1)} KB gzip on a first visit${delta === null ? "" : ` (${delta >= 0 ? "+" : ""}${delta.toFixed(1)} KB)`}`);
    if (delta !== null && delta > step) over.push(`${page} grew by ${delta.toFixed(1)} KB (the step is ${step} KB); ${culprit(now[page].files, base[page].files)}`);
  }
  for (const l of lines) out(l);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### First visit per page\n\n${lines.join("\n\n")}\n\n`);
  for (const l of over) err(l);
  return over.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(run(process.argv.slice(2)));
