// Did every spec run in exactly one shard? A check over what ran, not over what was planned: each shard names the spec files
// in its own JSON report, and the whole suite as Playwright lists it, and one job compares the shards at the end. (Each shard
// planning its split from a different timing file once left 43 specs in no shard and ran 41 twice, with every shard green.)
//   node scripts/e2e-ran.mjs record <out.json> <shard> <total> <results.json> <list.json>    (in each shard)
//   node scripts/e2e-ran.mjs check <dir of record files>                                     (once, after the shards)
import fs from "node:fs";
import path from "node:path";

const [mode, ...rest] = process.argv.slice(2);
const fail = (msg) => {
  console.error(`::error::${msg}`);
  process.exit(1);
};

// The spec files of a Playwright JSON report: the top suites are the files.
const specFiles = (file) =>
  [...new Set((JSON.parse(fs.readFileSync(file, "utf8")).suites ?? []).map((s) => path.basename(s.file ?? s.title)))].sort();

if (mode === "record") {
  const [out, shard, total, results, list] = rest;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ shard: Number(shard), total: Number(total), ran: specFiles(results), suite: specFiles(list) }) + "\n");
} else if (mode === "check") {
  const [dir] = rest;
  const records = fs.existsSync(dir)
    ? fs.readdirSync(dir, { recursive: true }).filter((f) => String(f).endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(dir, String(f)), "utf8")))
    : [];
  if (!records.length) fail("no shard said what it ran");
  const total = records[0].total;
  const shards = records.map((r) => r.shard).sort((a, b) => a - b);
  if (records.some((r) => r.total !== total) || shards.length !== total || shards.some((s, i) => s !== i + 1))
    fail(`expected shards 1 to ${total}, have: ${shards.join(" ")}`);
  const suite = records[0].suite;
  if (!suite.length || records.some((r) => r.suite.join() !== suite.join())) fail("the shards do not list the same suite");
  const count = new Map(suite.map((f) => [f, 0]));
  for (const r of records) for (const f of r.ran) count.set(f, (count.get(f) ?? 0) + 1);
  const none = [...count].filter(([, n]) => n === 0).map(([f]) => f);
  const more = [...count].filter(([, n]) => n > 1).map(([f]) => f);
  if (none.length) console.error(`ran in no shard (${none.length}):\n${none.join("\n")}`);
  if (more.length) console.error(`ran in more than one shard (${more.length}):\n${more.join("\n")}`);
  if (none.length || more.length) fail(`${none.length} spec files ran in no shard, ${more.length} ran in more than one`);
  console.log(`${suite.length} spec files, each in exactly one of ${total} shards`);
} else {
  console.error("usage: e2e-ran.mjs record <out> <shard> <total> <results.json> <list.json> | check <dir>");
  process.exit(2);
}
