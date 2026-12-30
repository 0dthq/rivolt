import { afterEach, describe, expect, it, vi } from "vitest";
import type { Charge } from "./api";
import { costView, fetchRoadTrips, insightText, minutesText, tripDayLabel, tripDistance, troubleTitle, unknownCosts, type ChargingTrouble } from "./wholeTrip";

describe("costView", () => {
  it("gives no figure when nothing has a price, and says what is missing", () => {
    expect(costView(0, 0, 2, "USD")).toEqual({ text: null, estimated: false, notes: ["2 charges have no price"], complete: false });
  });
  it("a free day is a real zero", () => {
    expect(costView(0, 0, 0, "USD").text).toMatch(/0\.00/);
  });
  it("a charge in another currency is not a zero", () => {
    expect(costView(0, 0, 0, "USD", 1)).toEqual({ text: null, estimated: false, notes: ["1 charge is in another currency"], complete: false });
    expect(costView(12, 0, 0, "USD", 2).text).toMatch(/12\.00/);
  });
  it("a charge with no energy count and no price is not a zero", () => {
    expect(costView(0, 0, 0, "USD", 0, 1)).toEqual({ text: null, estimated: false, notes: ["1 charge has no energy recorded, so no price"], complete: false });
  });
  it("shows no zero, and isn't complete, until the charges are known", () => {
    expect(costView(0, 0, 0, "USD", 0, null)).toEqual({ text: null, estimated: false, notes: [], complete: false });
    expect(costView(12, 0, 0, "USD", 0, null)).toMatchObject({ complete: false, notes: [] });
    const c = (o: object) => ({ EnergyAddedKWh: 0, StartSoCPct: 40, EndSoCPct: 80, Cost: 0, ...o }) as Charge;
    const all = new Map([["lost", c({})], ["free", c({ CostSource: "user" })], ["billed", c({ CostSource: "rivian" })], ["paid", c({ Cost: 9 })], ["metered", c({ EnergyAddedKWh: 30 })], ["failed", c({ EndSoCPct: 40 })]]);
    expect(unknownCosts([...all.keys()], all)).toBe(1);
    expect(unknownCosts(["free", "billed", "paid", "metered", "failed"], all)).toBe(0);
    expect(unknownCosts(["free", "lost", "under a minute, so not listed"], all)).toBe(1);
    expect(unknownCosts(["free"], null)).toBeNull();
    expect(unknownCosts([], null)).toBe(0);
  });
  it("marks an estimate, whole or in part, and never writes a tilde", () => {
    const part = costView(40, 15, 1, "USD");
    expect(part.estimated).toBe(true);
    expect(part.notes[0]).toMatch(/^Includes .*15\.00 estimated$/);
    expect(part.notes[1]).toBe("1 charge has no price");
    expect(costView(15, 15, 0, "USD").notes).toEqual(["Estimated"]);
    expect(`${part.text} ${part.notes.join(" ")}`).not.toContain("~");
  });
});

describe("wording", () => {
  const trouble = (o: Partial<ChargingTrouble>): ChargingTrouble => ({ started_at: "", date: "", network: "", charge_ids: [], failed_at_least: 0, cut_off: 0, reasons: [], worked: null, ...o });
  it("counts failed plug-ins as a floor", () => {
    expect(troubleTitle(trouble({ failed_at_least: 4 }))).toBe("At least 4 plug-ins failed");
    expect(troubleTitle(trouble({ failed_at_least: 1, cut_off: 1 }))).toBe("At least 1 plug-in failed, 1 session was cut off and started again");
  });
  it("words a distance in the reader's unit and leaves other lines as sent", () => {
    expect(insightText({ code: "different_route", detail: "x", miles: 100 }, "km")).toBe("Took a different route from the plan for about 161 km.");
    expect(insightText({ code: "left_low", detail: "Left with 71%; the plan had 85%." }, "km")).toBe("Left with 71%; the plan had 85%.");
  });
  it("does not shift a calendar day", () => {
    expect(tripDayLabel("2026-10-03")).toContain("3");
    expect(tripDistance(250, "mi")).toBe("250 mi");
    expect(minutesText(119.7)).toBe("2 h");
    expect(minutesText(80)).toBe("1 h 20 min");
  });
});

describe("fetchRoadTrips", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("asks from before the period for a trip that ended in it, and leaves out what had ended before", async () => {
    const trip = (id: string, ended_at: string) => ({ trip_id: id, ended_at });
    const asked: URL[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      asked.push(new URL(u, "http://x"));
      return new Response(JSON.stringify({ currency: "USD", trips: [trip("in", "2026-10-20T00:00:00Z"), trip("over", "2026-10-02T00:00:00Z"), trip("before", "2026-09-30T00:00:00Z")] }), { headers: { "content-type": "application/json" } });
    }));
    const start = new Date("2026-10-01T00:00:00Z"), end = new Date("2026-11-01T00:00:00Z");
    expect((await fetchRoadTrips(start, end)).trips.map((t) => t.trip_id)).toEqual(["in", "over"]);
    expect(asked[0].searchParams.get("from")).toBe("2026-08-02T00:00:00.000Z");
    // Never more than the server takes in one question.
    await fetchRoadTrips(new Date("2025-12-01T00:00:00Z"), end);
    await fetchRoadTrips(null, end);
    for (const u of asked.slice(1)) expect(Date.parse(u.searchParams.get("to")!) - Date.parse(u.searchParams.get("from")!)).toBe(365 * 86_400_000);
  });
});
