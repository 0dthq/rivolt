// Counts a repeated spec (.github/workflows/e2e-repeat.yml):   node scripts/e2e-repeat.mjs <machines> <results.json>...
// Prints a Markdown table, failed X of N for each test, then the errors with how often each came. Exit 1 when a test failed, when a machine's report
// is missing (its runs are not in the numbers, which is said), or when no test ran.
import fs from "node:fs";

const [machines, ...paths] = process.argv.slice(2);
const reports = paths.filter((p) => fs.existsSync(p)).map((p) => JSON.parse(fs.readFileSync(p, "utf8")));
const seen = new Map();
const walk = (suite, titles) => {
  for (const spec of suite.specs ?? []) {
    const name = [...titles, spec.title].join(" › ");
    const t = seen.get(name) ?? { ran: 0, failed: 0, ms: 0, errors: new Map() };
    seen.set(name, t);
    for (const r of (spec.tests ?? []).flatMap((x) => x.results ?? [])) {
      if (r.status === "skipped") continue;
      t.ran++;
      t.ms += r.duration ?? 0;
      if (r.status === "passed") continue;
      t.failed++;
      const [first, ...more] = (r.error?.message ?? r.status).replace(/\u001b\[[0-9;]*m/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
      const at = r.error?.location ? ` (line ${r.error.location.line})` : "";
      const detail = more.find((l) => /^(Locator|Expected|waiting for)/.test(l));
      const e = `${first}${detail ? ` ${detail}` : ""}${at}`.replace(/`/g, "'").slice(0, 240);
      t.errors.set(e, (t.errors.get(e) ?? 0) + 1);
    }
  }
  for (const s of suite.suites ?? []) walk(s, s.title && s.title !== suite.title ? [...titles, s.title] : titles);
};
for (const r of reports) for (const s of r.suites ?? []) walk(s, [s.title]);

const all = [...seen].filter(([, t]) => t.ran).sort(([a, x], [b, y]) => y.failed / y.ran - x.failed / x.ran || a.localeCompare(b));
const sum = (k) => all.reduce((n, [, t]) => n + t[k], 0);
const missing = Number(machines) - reports.length;
// A setup error (a spec that does not load) leaves no test at all in the report.
const broken = reports.flatMap((r) => r.errors ?? []).map((e) => (e.message ?? "").split("\n")[0].slice(0, 240));
console.log(all.length ? `**${sum("failed")} of ${sum("ran")} runs failed**\n\n| Test | Failed | Ran | Mean |\n|---|---|---|---|` : "**No test ran.**");
for (const [name, t] of all) console.log(`| ${name.replace(/\|/g, "\\|")} | ${t.failed} | ${t.ran} | ${(t.ms / t.ran / 1000).toFixed(1)} s |`);
for (const [name, t] of all.filter(([, t]) => t.failed)) {
  console.log(`\n${name}`);
  for (const [e, n] of [...t.errors].sort((a, b) => b[1] - a[1])) console.log(`- ${n} times: \`${e}\``);
}
if (missing > 0) console.log(`\n**${missing} of ${machines} machines gave no result: their runs are not counted.**`);
for (const e of new Set(broken)) console.log(`\nError outside a test: \`${e.replace(/`/g, "'")}\``);
process.exit(!all.length || sum("failed") || missing > 0 || broken.length ? 1 : 0);
