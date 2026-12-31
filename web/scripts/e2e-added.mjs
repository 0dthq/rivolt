// How many seconds of browser tests a pull request adds, printed on the run page. It never fails anything.
//   git diff -U0 <base> <head> -- e2e | node scripts/e2e-added.mjs <results.json>...
// A test is new when the line that starts it is one the diff adds (a renamed one counts too); a test made in a loop counts every time it
// ran. New rows in a list that an old loop reads are not seen.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SAY_WHY_OVER_S = 30;

// The line numbers the diff adds, by the spec's file name.
export function addedLines(diff) {
  const lines = new Map();
  let file = null;
  for (const l of diff.split("\n")) {
    if (l.startsWith("+++ ")) file = l.endsWith(".pw.ts") ? path.basename(l) : null;
    const hunk = file && /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (!hunk) continue;
    if (!lines.has(file)) lines.set(file, new Set());
    for (let n = +hunk[1], end = n + Number(hunk[2] ?? 1); n < end; n++) lines.get(file).add(n);
  }
  return lines;
}

export function seconds(reports, lines) {
  const byFile = new Map();
  const walk = (suite, file) => {
    const f = path.basename(suite.file || file);
    for (const spec of suite.specs ?? []) {
      if (!lines.get(f)?.has(spec.line)) continue;
      const ms = (spec.tests ?? []).flatMap((t) => t.results ?? []).reduce((sum, r) => sum + (r.duration ?? 0), 0);
      const row = byFile.get(f) ?? { file: f, tests: 0, seconds: 0 };
      byFile.set(f, { ...row, tests: row.tests + 1, seconds: row.seconds + ms / 1000 });
    }
    for (const s of suite.suites ?? []) walk(s, f);
  };
  for (const r of reports) for (const s of r.suites ?? []) walk(s, s.file);
  return [...byFile.values()].sort((a, b) => b.seconds - a.seconds);
}

export function words(rows) {
  const total = Math.round(rows.reduce((s, r) => s + r.seconds, 0));
  const tests = rows.reduce((s, r) => s + r.tests, 0);
  const why = total > SAY_WHY_OVER_S ? ` Over ${SAY_WHY_OVER_S} s: say in the PR why a component or unit test is not enough.` : "";
  return [`Browser tests this pull request adds: ${tests}, ${total} s of test time.${why}`, ...rows.map((r) => `- ${r.file}: ${r.tests}, ${Math.round(r.seconds)} s`)];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const reports = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
  const [head, ...rows] = words(seconds(reports, addedLines(fs.readFileSync(0, "utf8"))));
  console.log([head, ...rows].join("\n"));
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Browser tests added::${head}`);
}
