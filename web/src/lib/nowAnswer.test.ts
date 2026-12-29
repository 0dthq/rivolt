import { describe, expect, it } from "vitest";
import { chargeAnswer, clockParts, driveAnswer, driveProgress, minutesLeft, parkedAnswer, rangeAtLimit, toGo } from "./nowAnswer";
import { parkedSummary } from "./parkedSeries";
import type { ParkedSeries } from "./api";
import { chargeFinishMs, clock } from "./nowState";

const now = Date.UTC(2026, 0, 1, 12, 0, 20);
const charging = { etaHours: 30.006 / 60, etaSource: "truck" as const, live: true, limitPct: 80, range: "186 mi", nowMs: now };
const said = (ms: number) => {
  const p = clockParts(ms);
  return `${p.time}${p.mark ? ` ${p.mark}` : ""}`;
};

describe("charging", () => {
  it("leads with the finish time, counted from now, and the minutes left round up to it", () => {
    const a = chargeAnswer(charging);
    expect(a.label).toBe("Reaches 80% at");
    expect(said(chargeFinishMs(charging.etaHours, now))).toBe(clock(now + 31 * 60_000).replace(/\s+/, " "));
    expect(`${a.big} ${a.unit}`.replace(/ null$/, "")).toBe(said(now + 31 * 60_000));
    expect(a.sub).toBe("31 min left");
    expect(a.rangeUnderRing).toBe(true);
  });
  it("says (est.) on our own estimate, Full at for a full charge, Done at with no limit", () => {
    expect(chargeAnswer({ ...charging, etaSource: "estimate" }).sub).toBe("31 min left (est.)");
    expect(chargeAnswer({ ...charging, limitPct: 100 }).label).toBe("Full at");
    expect(chargeAnswer({ ...charging, limitPct: null }).label).toBe("Done at");
  });
  it("leads with the range while no finish time is known, or the reading is old", () => {
    for (const a of [chargeAnswer({ ...charging, etaHours: null }), chargeAnswer({ ...charging, live: false })]) {
      expect(a).toMatchObject({ label: "Range", big: "186 mi", sub: "Charging to 80%", subQuiet: true, rangeUnderRing: false });
    }
    expect(chargeAnswer({ ...charging, etaHours: null, range: null }).big).toBe("—");
  });
  it("minutes read as hours past the hour", () => {
    expect(minutesLeft(0.4878)).toBe("30 min");
    expect(minutesLeft(206 / 60)).toBe("3 h 26 min");
    expect(minutesLeft(0.0001)).toBe("1 min");
  });
  it("the range at the limit is scaled from today's", () => {
    expect(rangeAtLimit(50, 150, 80)).toBe(240);
    expect(rangeAtLimit(0, 150, 80)).toBeNull();
    expect(rangeAtLimit(50, null, 80)).toBeNull();
  });
});

describe("driving", () => {
  const eta = new Date(now + 25 * 60_000).toISOString();
  it("leads with the arrival time and the distance to the destination", () => {
    expect(driveAnswer({ destination: { name: "Test Depot", eta, left: "12 mi" }, known: true, range: "186 mi" })).toMatchObject({ label: "Arrive", sub: "12 mi to Test Depot", rangeUnderRing: true });
    expect(driveAnswer({ destination: { name: " ", eta, left: "12 mi" }, known: true, range: null }).sub).toBe("12 mi to go");
    expect(driveAnswer({ destination: { name: "Test Depot", eta, left: null }, known: true, range: null }).sub).toBe("To Test Depot");
  });
  it("without a destination leads with the range, and says why only when the truck answered", () => {
    expect(driveAnswer({ destination: null, known: true, range: "186 mi" })).toMatchObject({ label: "Range left", big: "186 mi", sub: "No destination set in the truck", rangeUnderRing: false });
    expect(driveAnswer({ destination: null, known: false, range: "186 mi" }).sub).toBeNull();
    expect(driveAnswer({ destination: { name: "x", eta: "junk", left: null }, known: true, range: "186 mi" }).label).toBe("Range left");
  });
  it("the way line's share is by the clock, never under a fifth, and gone once the arrival time is past", () => {
    const start = now - 30 * 60_000;
    expect(driveProgress(start, now + 30 * 60_000, now)).toBeCloseTo(0.5);
    expect(driveProgress(now, now + 30 * 60_000, now)).toBe(0.2);
    expect(driveProgress(start, now - 1, now)).toBeNull();
    expect(driveProgress(Number.NaN, now + 1000, now)).toBeNull();
    expect(toGo(now + 25 * 60_000, now)).toBe("25 min to go");
    expect(toGo(now + 65 * 60_000, now)).toBe("1 h 5 min to go");
    expect(toGo(now, now)).toBeNull();
  });
});

describe("parked", () => {
  it("leads with the range, then the loss since parked", () => {
    expect(parkedAnswer({ range: "186 mi", change: { value: "−1.7%", since: "since 10:01 PM" } })).toMatchObject({ label: "Range", sub: "−1.7% since parked", rangeUnderRing: false });
    expect(parkedAnswer({ range: "186 mi", change: { value: "−2.0%", since: "in 24 h" } }).sub).toBe("−2.0% in 24 h");
    expect(parkedAnswer({ range: null, change: null })).toMatchObject({ big: "—", sub: null });
  });
});

describe("the parked loss names its span", () => {
  const at = (h: number) => new Date(Date.UTC(2026, 10, 20, h)).toISOString();
  const series = (socs: number[]) =>
    ({ from: at(0), to: at(5), parked_since: at(2), points: socs.map((soc, i) => ({ t: at(i + 1), soc, seg: i < 1 ? 0 : 1 })) }) as unknown as ParkedSeries;
  const sub = (socs: number[]) => parkedAnswer({ range: null, change: parkedSummary(series(socs), null) }).sub;

  it("says since parked, or the time when the truck was charged where it stands", () => {
    expect(sub([70, 70, 69, 68])).toBe("\u22122.0% since parked");
    expect(sub([60, 80, 79, 78])).toMatch(/^\u22122\.0% since \d{1,2}:\d{2}/);
  });
});
