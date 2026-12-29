import assert from "node:assert/strict";
import { test } from "node:test";
import { lookAt, nextSlot, pairTimes, problems } from "./pair.mjs";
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
  assert.equal(nextSlot(refused, Date.parse("2026-12-29T10:32:00Z")), Date.parse("2026-12-29T11:03:40Z"));
  assert.equal(nextSlot(booked, Date.now()), null);
});

test("a slot past midnight is the next day's", () => {
  const l = pairLines({ status: 409, body: { error: "too soon", free_at: "2026-12-30T00:10:00Z" } }, { status: 0, body: {} });
  assert.equal(nextSlot(l, Date.parse("2026-12-29T23:50:00Z")), Date.parse("2026-12-30T00:10:40Z"));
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
