import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { lookAt, nextSlot, pairTimes, problems, runPair } from "./pair.mjs";
import { pairLines } from "./sim.mjs";

const run = (kind, start, end) => ({ status: 200, body: { active: { id: "r1", kind, start, end } } });
const booked = pairLines(run("drive_short", "2026-12-29T11:04:10Z", "2026-12-29T11:10:00Z"), run("charge_short", "2026-12-29T11:10:00Z", "2026-12-29T11:15:00Z"));
const refused = pairLines({ status: 409, body: { error: "too soon", free_at: "2026-12-29T11:03:00Z" } }, { status: 0, body: {} });
const state = (s, status) => ({ id: `now/state:${s}`, status });
const good = () => ({ full: { exit: 0, lines: booked }, drive: { exit: 0, lines: [state("driving", "PASS")] }, charge: { exit: 0, lines: [state("charging", "PASS")] }, after: { exit: 0, lines: [state("parked", "PASS")] } });

test("a booked pair gives the times to look", () => {
  const at = lookAt(pairTimes(booked));
  assert.deepEqual(Object.values(at).map((t) => new Date(t).toISOString().slice(11, 19)), ["11:05:10", "11:11:40", "11:16:20"]);
});

test("a refused booking has no times and names its next slot", () => {
  assert.equal(pairTimes(refused), null);
  assert.equal(nextSlot(refused, Date.parse("2026-12-29T10:32:00Z")), Date.parse("2026-12-29T11:04:05Z"));
  assert.equal(nextSlot(booked, Date.now()), null);
});

test("a slot past midnight is the next day's", () => {
  const l = pairLines({ status: 409, body: { error: "too soon", free_at: "2026-12-30T00:10:00Z" } }, { status: 0, body: {} });
  assert.equal(nextSlot(l, Date.parse("2026-12-29T23:50:00Z")), Date.parse("2026-12-30T00:11:05Z"));
});

test("a clean set counts", () => assert.deepEqual(problems(good()), []));

test("a refused booking does not count, nor do the parts it kept from running", () => {
  const p = problems({ full: { exit: 1, lines: refused } });
  assert.ok(p.some((x) => x.startsWith("full: FAIL sim:drive booked")));
  for (const n of ["drive", "charge", "after"]) assert.ok(p.includes(`${n}: not run`));
});

test("a FAIL in any part, a state not seen, a missing result and a bad exit are each named", () => {
  assert.deepEqual(problems({ ...good(), after: { exit: 1, lines: [{ id: "x", status: "FAIL", detail: "d" }] } }), ["after: FAIL x  d"]);
  assert.deepEqual(problems({ ...good(), charge: { exit: 0, lines: [state("charging", "NOT SEEN")] } }), ["charge: charging not seen"]);
  assert.deepEqual(problems({ ...good(), drive: { exit: 2, lines: [] } }), ["drive: no result (exit 2)"]);
  assert.deepEqual(problems({ ...good(), after: { exit: 3, lines: [state("parked", "PASS")] } }), ["after: exit 3"]);
});

test("a slot that has just passed is due now, not tomorrow, over midnight too", () => {
  assert.equal(nextSlot(refused, Date.parse("2026-12-29T11:09:00Z")), Date.parse("2026-12-29T11:04:05Z"));
  const l = pairLines({ status: 409, body: { error: "too soon", free_at: "2026-12-29T23:58:00Z" } }, { status: 0, body: {} });
  assert.equal(nextSlot(l, Date.parse("2026-12-30T00:01:00Z")), Date.parse("2026-12-29T23:59:05Z"));
});

test("a run under way is waited out", () => {
  const l = pairLines({ status: 409, body: { error: "a run is under way", under_way: { kind: "drive", start: "2026-12-29T10:34:00Z", end: "2026-12-29T11:02:00Z" } } }, { status: 0, body: {} });
  assert.equal(nextSlot(l, Date.parse("2026-12-29T10:40:00Z")), Date.parse("2026-12-29T11:02:05Z"));
});

// A stand-in for the runner: each call takes the next result of that part.
const play = async (byName, slotMin) => {
  const log = [], calls = []; let clock = Date.parse("2026-12-29T10:50:00Z");
  const exit = await runPair({ slotMin, now: () => clock, until: async (t) => { clock = Math.max(clock, t); }, log: (l) => log.push(l), run: (name, folder) => { calls.push(folder); return byName[name].shift(); } });
  return { exit, log, calls };
};
const results = () => { const g = good(); return Object.fromEntries(Object.entries(g).map(([k, v]) => [k, [{ ...v, version: "v1" }]])); };

test("a refused booking is tried again at its slot, in a folder of its own", async () => {
  const r = results(); r.full.unshift({ exit: 1, version: "v1", lines: refused });
  const { exit, calls } = await play(r);
  assert.equal(exit, 0); assert.deepEqual(calls, ["full", "full-2", "drive", "charge", "after"]);
});

test("a page that failed in the refused try still counts after a clean retry", async () => {
  const r = results(); r.full.unshift({ exit: 1, version: "v1", lines: [...refused, { id: "page", status: "FAIL", detail: "broken" }] });
  const { exit, log } = await play(r);
  assert.equal(exit, 1); assert.ok(log.includes("PAIR  full, try 1: FAIL page  broken"));
});

test("a slot further off than allowed is named, and nothing else runs", async () => {
  const r = results(); r.full.unshift({ exit: 1, version: "v1", lines: refused });
  const { exit, log, calls } = await play(r, 5);
  assert.equal(exit, 1); assert.deepEqual(calls, ["full"]); assert.ok(log.some((l) => /next free slot is 11:04:05Z/.test(l)));
});

test("parts on different versions do not count", async () => {
  const r = results(); r.charge[0].version = "v2";
  const { exit, log } = await play(r);
  assert.equal(exit, 1); assert.ok(log.includes("PAIR  parts ran on different versions: v1, v2"));
});

test("started through a linked folder it still runs", () => {
  const link = join(mkdtempSync(join(tmpdir(), "pair-")), "gate"); symlinkSync(dirname(fileURLToPath(import.meta.url)), link);
  const r = spawnSync(process.execPath, [join(link, "pair.mjs")], { encoding: "utf8" });
  assert.equal(r.status, 2); assert.match(r.stderr, /usage: pair\.mjs/);
});
