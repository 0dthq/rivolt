// What grew since another build, chunk by chunk (gzip), as a markdown list for whoever cuts a release. Information only: it never fails on size.
//   node scripts/chunk-growth.mjs DIST OTHERDIST NAME    DIST against OTHERDIST, which the list calls NAME
import { readdirSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { plain } from "./page-size.mjs";

// { "Page.js": KB } for every script and stylesheet; files that differ only in their hash are one entry.
export function chunkSizes(dist) {
  const out = {};
  const dir = join(dist, "assets");
  for (const f of readdirSync(dir).filter((n) => /\.(m?js|css)$/.test(n))) {
    out[plain(f)] = (out[plain(f)] ?? 0) + gzipSync(readFileSync(join(dir, f))).length / 1024;
  }
  return out;
}

const signed = (kb) => `${kb < 0 ? "" : "+"}${kb.toFixed(1)}`;

export function growth(now, then, name, top = 15) {
  const rows = [...new Set([...Object.keys(now), ...Object.keys(then)])]
    .map((f) => ({ f, diff: (now[f] ?? 0) - (then[f] ?? 0), note: !(f in then) ? " (new)" : !(f in now) ? " (gone)" : "" }))
    .filter((r) => Math.abs(r.diff) >= 0.1)
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  return [
    `### Web build since ${name}: ${signed(sum(now) - sum(then))} KB gzip (${sum(now).toFixed(1)} KB now)`,
    "",
    ...rows.slice(0, top).map((r) => `- ${signed(r.diff)} KB ${r.f}${r.note}`),
    ...(rows.length > top ? [`- and ${rows.length - top} smaller changes`] : []),
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [dist, other, name] = process.argv.slice(2);
  if (!dist || !other) {
    console.error("usage: chunk-growth.mjs DIST OTHERDIST NAME");
    process.exit(2);
  }
  console.log(growth(chunkSizes(dist), chunkSizes(other), name ?? other));
}
