// A browser test that fails and then passes on the second try makes the run red. The one exception is
// e2e/second-try.json: the tests already known to do this, which may only get fewer.
//   node scripts/e2e-second-try.mjs check <results.json>...
//       Fails when a test that is not on the list passed only on the second try, or when there is no report to
//       read. A listed one is still named in the output.
//   node scripts/e2e-second-try.mjs shrink <list on the base branch>
//       Fails when this branch's list names a test the base branch's list does not.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const LIST = new URL("../e2e/second-try.json", import.meta.url);
const key = (t) => `${t.file} › ${t.title}`;

// A test's title here is its describe titles and its own, joined by " › ": two tests in one file can share the last part.
// The report's outermost suite is the file.
function secondTries(suite, file, describes) {
  const f = suite.file || file;
  const own = (suite.specs ?? []).flatMap((spec) =>
    (spec.tests ?? []).filter((t) => t.status === "flaky").map(() => ({ file: path.basename(f), title: [...describes, spec.title].join(" › ") })),
  );
  return own.concat((suite.suites ?? []).flatMap((s) => secondTries(s, f, [...describes, s.title])));
}

export function check(reports, list) {
  const known = new Set(list.map(key));
  const seen = [...new Set(reports.flatMap((r) => (r.suites ?? []).flatMap((s) => secondTries(s, s.file, []))).map(key))];
  return { unlisted: seen.filter((t) => !known.has(t)), listed: seen.filter((t) => known.has(t)) };
}

export function added(baseList, list) {
  const before = new Set(baseList.map(key));
  return list.map(key).filter((t) => !before.has(t));
}

const json = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function main([mode, ...paths]) {
  if (mode === "shrink" && paths.length === 1) {
    const more = added(json(paths[0]), json(LIST));
    if (!more.length) return 0;
    console.log(`::error::e2e/second-try.json may only get shorter. Added here:`);
    for (const t of more) console.log(`- ${t}`);
    return 1;
  }
  if (mode === "check" && paths.length) {
    const missing = paths.filter((p) => !fs.existsSync(p));
    if (missing.length) {
      console.log(`::error::no test report at ${missing.join(", ")}: cannot tell whether a test needed a second try`);
      return 1;
    }
    const { unlisted, listed } = check(paths.map(json), json(LIST));
    for (const t of listed) console.log(`::warning::passed only on the second try (on the known list): ${t}`);
    for (const t of unlisted) console.log(`::error::failed, then passed on the second try: ${t}`);
    return unlisted.length ? 1 : 0;
  }
  console.error("usage: e2e-second-try.mjs check <results.json>... | shrink <base list.json>");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(main(process.argv.slice(2)));
