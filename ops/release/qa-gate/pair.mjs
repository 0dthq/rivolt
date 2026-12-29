// The gate's run with its own simulated drive and charge, start to end: the full runner with --sim, then the runner once while the truck drives, once
// while it charges and once after both. A refused booking is waited out when the server names the next free slot. Ends 0 only when no part has a FAIL
// and driving and charging were each seen; the last lines say what is missing.
//   node ops/release/qa-gate/pair.mjs --out DIR [--wait-slot MINUTES] [run.mjs options, passed on to every part; --validated, --rc and --wait-version to the full run only]
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FAIL } from "./lib.mjs";

const find = (lines, id) => lines.find((l) => l.id === id);

// The pair's times from the runner's own lines ("<id> <start> to <end>"), or null when one of the two was not booked.
export function pairTimes(lines) {
  const at = (id) => { const l = find(lines, id), m = l && l.status !== FAIL && / (\S+) to (\S+)$/.exec(l.detail ?? ""); return m ? [Date.parse(m[1]), Date.parse(m[2])] : null; };
  const drive = at("sim:drive booked"), charge = at("sim:charge booked");
  return drive && charge && [...drive, ...charge].every(Number.isFinite) ? { drive, charge } : null;
}

// When each part looks: the truck shows driving a minute into the drive, charging 100 s into the charge, and is parked again 80 s after it.
export const lookAt = ({ drive, charge }) => ({ drive: drive[0] + 60e3, charge: charge[0] + 100e3, after: charge[1] + 80e3 });

// The next free slot a refusal names ("next bookable at HH:MMZ"), as the first such time after now; null when it names none.
export function nextSlot(lines, now) {
  const m = lines.filter((l) => l.status === FAIL).map((l) => /next bookable at (\d\d):(\d\d)Z/.exec(l.detail ?? "")).find(Boolean);
  if (!m) return null;
  const t = new Date(now); t.setUTCHours(+m[1], +m[2], 40, 0);
  if (t.getTime() < now - 60e3) t.setUTCDate(t.getUTCDate() + 1);
  return t.getTime();
}

// What keeps a set of parts from counting: every FAIL, a part that ended badly or wrote nothing, and a state its part did not see.
export function problems(parts) {
  const out = [];
  for (const [name, { exit, lines }] of Object.entries(parts)) {
    if (!lines?.length) { out.push(`${name}: no result (exit ${exit})`); continue; }
    const fails = lines.filter((l) => l.status === FAIL);
    out.push(...fails.map((l) => `${name}: FAIL ${l.id}  ${l.detail ?? ""}`));
    if (exit !== 0 && !fails.length) out.push(`${name}: exit ${exit}`);
  }
  for (const [name, state] of [["drive", "driving"], ["charge", "charging"]]) {
    if (parts[name]?.lines?.length && find(parts[name].lines, `now/state:${state}`)?.status !== "PASS") out.push(`${name}: ${state} not seen`);
  }
  for (const name of ["full", "drive", "charge", "after"]) if (!parts[name]) out.push(`${name}: not run`);
  return out;
}

async function main(argv) {
  const take = (flag) => { const i = argv.indexOf(flag); return i < 0 ? undefined : argv.splice(i, 2)[1]; };
  const out = take("--out"), slotMin = Number(take("--wait-slot") ?? 45);
  if (!out || !Number.isFinite(slotMin)) { console.error("usage: pair.mjs --out DIR [--wait-slot MINUTES] [run.mjs options]"); return 2; }
  const full = ["--validated", "--rc", "--wait-version"].flatMap((f) => { const v = take(f); return v === undefined ? [] : [f, v]; });
  const run = (name, extra = []) => {
    const dir = join(resolve(out), name), t0 = Date.now();
    const exit = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), "run.mjs"), "--out", dir, ...argv, ...extra], { stdio: "inherit" }).status;
    // Only this run's result counts, not one an earlier run left in the same folder.
    let lines = [];
    try { const r = JSON.parse(readFileSync(join(dir, "results.json"), "utf8")); if (Date.parse(r.meta.at) >= t0) lines = r.lines; } catch { /* no result: problems() says so */ }
    return { exit, lines };
  };
  const until = (t) => new Promise((ok) => setTimeout(ok, Math.max(0, t - Date.now())));
  const hm = (t) => new Date(t).toISOString().slice(11, 19) + "Z";
  const parts = {};
  for (let tries = 1; ; tries++) {
    parts.full = run("full", [...full, "--sim"]);
    const slot = pairTimes(parts.full.lines) ? null : nextSlot(parts.full.lines, Date.now());
    if (!slot) break;
    if (tries === 3 || slot - Date.now() > slotMin * 60e3) { console.log(`PAIR  booking refused; the next free slot is ${hm(slot)}`); break; }
    console.log(`PAIR  booking refused; waiting for the next free slot, ${hm(slot)}`);
    await until(slot);
  }
  const times = pairTimes(parts.full.lines);
  if (times) for (const [name, t] of Object.entries(lookAt(times))) { await until(t); console.log(`PAIR  ${name} at ${hm(Date.now())}`); parts[name] = run(name); }
  const bad = problems(parts);
  for (const b of bad) console.log(`PAIR  ${b}`);
  console.log(bad.length ? `PAIR  does not count: ${bad.length} open` : "PAIR  PASS: no FAIL in any part, driving and charging seen");
  return bad.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
