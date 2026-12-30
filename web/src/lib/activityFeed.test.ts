import { describe, expect, it } from "vitest";
import type { Charge, Drive } from "./api";
import { buildFeed, chargeCostLine, chargeNoPrice, driveMissingEnergy, withRoadTrips } from "./activityFeed";
import type { RoadTrip } from "./wholeTrip";

const HOME = { latitude: 40, longitude: -90 };
function drive(id: string, start: string, mi: number, p: Partial<Drive> = {}): Drive {
  return {
    ID: id, StartedAt: start, EndedAt: start, DistanceMi: mi, EnergyUsedKWh: mi * 0.4,
    StartLat: 40, StartLon: -90, EndLat: 41, EndLon: -90, ...p,
  } as Drive;
}
function charge(id: string, start: string, p: Partial<Charge> = {}): Charge {
  return { ID: id, StartedAt: start, EndedAt: start, FinalState: "charging_complete", Cost: 0, Currency: "USD", MaxPowerKW: 7, Lat: 40, Lon: -90, ...p } as Charge;
}
const opts = { home: HOME, filter: "all" as const, tz: "UTC" };

describe("buildFeed", () => {
  it("groups by day, newest first, and merges drives with charges", () => {
    const days = buildFeed(
      [drive("d1", "2026-10-02T10:00:00Z", 10), drive("d0", "2026-10-01T10:00:00Z", 10)],
      [charge("c1", "2026-10-02T20:00:00Z")],
      opts,
    );
    expect(days.map((d) => d.day)).toEqual(["2026-10-02", "2026-10-01"]);
    expect(days[0].items.map((i) => i.kind)).toEqual(["charge", "drive"]);
  });
  it("folds runs of short drives into one errands row, not lone ones", () => {
    const days = buildFeed(
      [
        drive("a", "2026-10-02T08:00:00Z", 1.2, { estimated_cost: 0.1 }),
        drive("b", "2026-10-02T09:00:00Z", 0.8, { estimated_cost: 0.1 }),
        drive("c", "2026-10-02T12:00:00Z", 20),
        drive("d", "2026-10-02T15:00:00Z", 1),
      ],
      [],
      opts,
    );
    const kinds = days[0].items.map((i) => i.kind);
    expect(kinds).toEqual(["drive", "drive", "errands"]);
    const e = days[0].items[2];
    expect(e.kind === "errands" && e.drives.length).toBe(2);
    expect(e.kind === "errands" && e.cost).toBeCloseTo(0.2);
  });
  it("never sums a partial errand cost", () => {
    const days = buildFeed(
      [drive("a", "2026-10-02T08:00:00Z", 1, { estimated_cost: 0.1 }), drive("b", "2026-10-02T09:00:00Z", 1)],
      [],
      opts,
    );
    const e = days[0].items[0];
    expect(e.kind === "errands" && e.cost).toBeNull();
  });
  it("filters, and labels Home only when inside the radius", () => {
    const only = buildFeed([drive("a", "2026-10-02T08:00:00Z", 9)], [charge("c", "2026-10-02T09:00:00Z")], { ...opts, filter: "charges" });
    expect(only[0].items).toHaveLength(1);
    expect(only[0].items[0].kind).toBe("charge");
    const d = buildFeed([drive("a", "2026-10-02T08:00:00Z", 9)], [], opts)[0].items[0];
    expect(d.kind === "drive" && d.from).toBe("Home");
    expect(d.kind === "drive" && d.to).toBeNull();
  });
});

describe("data-quality lines", () => {
  it("prices, frees, estimates and flags unpriced", () => {
    expect(chargeCostLine(charge("x", "2026-10-02T00:00:00Z", { Cost: 4.5 })).tone).toBe("ok");
    expect(chargeCostLine(charge("x", "2026-10-02T00:00:00Z", { CostSource: "user" })).text).toBe("Free");
    expect(chargeCostLine(charge("x", "2026-10-02T00:00:00Z", { estimated_cost: 3 })).tone).toBe("est");
    expect(chargeCostLine(charge("x", "2026-10-02T00:00:00Z")).text).toBe("Unpriced");
    // network estimate is dotted, not solid
    const net = chargeCostLine(charge("x", "2026-10-02T00:00:00Z", { Cost: 33.41, CostSource: "network_estimate", MaxPowerKW: 150 }));
    expect(net.tone).toBe("est");
    expect(net.text.startsWith("~")).toBe(false);
    // legacy fast charge stamped at the home rate reads as pending
    const legacy = charge("x", "2026-10-02T00:00:00Z", { Cost: 8, PricePerKWh: 0.11, MaxPowerKW: 150 });
    expect(chargeCostLine(legacy, 0.11).text).toBe("Estimate pending");
    expect(chargeCostLine(legacy).tone).toBe("ok");
    expect(driveMissingEnergy(drive("a", "2026-10-02T08:00:00Z", 8, { EnergyUsedKWh: 0 }))).toBe(true);
  });

  it("prefers the server's effective classification over client rules", () => {
    const t = "2026-10-02T00:00:00Z";
    // Stored as home rate on a 150 kW session, but the ledger says pending.
    const pending = charge("p", t, { Cost: 8, CostSource: "home_rate", MaxPowerKW: 150, cost_source_effective: "home_rate_misapplied" });
    expect(chargeCostLine(pending).text).toBe("Estimate pending");
    // Away AC is unknown even though a stored cost exists.
    expect(chargeCostLine(charge("a", t, { Cost: 3, cost_source_effective: "unknown" })).text).toBe("Unpriced");
    expect(chargeCostLine(charge("n", t, { Cost: 20, cost_source_effective: "network_estimate" })).tone).toBe("est");
    expect(chargeCostLine(charge("d", t, { Cost: 4, cost_source_effective: "home_rate", cost_source_derived: true })).tone).toBe("est");
    expect(chargeCostLine(charge("f", t, { Cost: 0, cost_source_effective: "user" })).text).toBe("Free");
  });
  it("labels fast and home from the server's kind and place", () => {
    const days = buildFeed([], [
      charge("g", "2026-10-02T00:00:00Z", { MaxPowerKW: 200, kind: "ac", place: "home" }), // glitched peak
    ], opts);
    const it0 = days[0].items[0];
    expect(it0.kind === "charge" && it0.fast).toBe(false);
    expect(it0.kind === "charge" && it0.atHome).toBe(true);
  });

  it("doesn't guess when classification is unavailable, and drops superseded duplicates", () => {
    const t = "2026-10-02T00:00:00Z";
    expect(chargeCostLine(charge("u", t, { Cost: 4, classification_unavailable: true })).text).toBe("Price unavailable");
    const days = buildFeed([], [charge("a", t), charge("dup", t, { ledger_flags: ["superseded"], counts_in_spend: false })], opts);
    expect(days[0].items).toHaveLength(1);
  });
});

describe("chargeCostLine: Charging now", () => {
  it("only for a genuinely open, recent session", () => {
    const recent = new Date(Date.now() - 2 * 60_000).toISOString();
    expect(chargeCostLine(charge("x", recent, { FinalState: "charging_active", EndedAt: recent })).text).toBe("Charging now");
  });
  it("not for finished charges whose final state is user/station stopped, or long-silent open ones", () => {
    const old = "2026-10-09T10:00:00Z";
    for (const FinalState of ["charging_user_stopped", "charging_station_stopped", "charging_station_error", "charging_scheduled", "charging_active"]) {
      expect(chargeCostLine(charge("x", old, { FinalState, EndedAt: old, Cost: 12 })).text).not.toBe("Charging now");
    }
  });
});


describe("a charge that added nothing", () => {
  const failed = { no_energy: true, no_price: true, EnergyAddedKWh: 0, StartSoCPct: 41, EndSoCPct: 41, cost_source_effective: "unknown" as const, FinalState: "charging_station_err" };
  it("is not asked for a price", () => {
    expect(chargeCostLine(charge("x", "2026-10-02T10:00:00Z", failed))).toEqual({ text: "", tone: "ok" });
    expect(chargeCostLine(charge("x", "2026-10-02T10:00:00Z", { ...failed, EnergyAddedKWh: 0.02 })).text).toBe("");
  });
  it("is not a charge whose energy count was lost", () => {
    expect(chargeCostLine(charge("x", "2026-10-02T10:00:00Z", { ...failed, no_energy: false, no_price: false, EndSoCPct: 60 })).text).toBe("Unpriced");
  });
  it("keeps a price that was really charged", () => {
    expect(chargeCostLine(charge("x", "2026-10-02T10:00:00Z", { ...failed, no_price: false, cost_source_effective: "user", Cost: 1 })).text).toContain("1");
  });
});

describe("a trace try priced by our own estimate", () => {
  it("shows no price", () => {
    const c = charge("x", "2026-10-02T10:00:00Z", { no_energy: true, no_price: true, EnergyAddedKWh: 0.02, StartSoCPct: 41, EndSoCPct: 41, Cost: 0.002, cost_source_effective: "home_rate", FinalState: "charging_station_err" });
    expect(chargeNoPrice(c)).toBe(true);
    expect(chargeCostLine(c).text).toBe("");
  });
});

describe("withRoadTrips", () => {
  const trip = (id: string, from: string, to: string) => ({ trip_id: id, started_at: from, ended_at: to }) as RoadTrip;
  const days = buildFeed([drive("d3", "2026-10-06T10:00:00Z", 10), drive("d2", "2026-10-04T10:00:00Z", 10), drive("d1", "2026-10-02T10:00:00Z", 10)], [], opts);
  const end = new Date("2026-11-01T00:00:00Z");
  const shape = (d: ReturnType<typeof withRoadTrips>) => d.map((x) => [x.day, x.trips.map((t) => t.trip_id), x.items.length]);

  it("puts a trip on the day it ended, the newest first, and leaves the day's drives as they are", () => {
    const trips = [trip("a", "2026-10-02T08:00:00Z", "2026-10-04T09:00:00Z"), trip("b", "2026-10-03T08:00:00Z", "2026-10-04T20:00:00Z")];
    expect(shape(withRoadTrips(days, trips, { end, more: false, tz: "UTC" }))).toEqual([["2026-10-06", [], 1], ["2026-10-04", ["b", "a"], 1], ["2026-10-02", [], 1]]);
  });
  it("one that ends after the period is on the period's last day, which it gets for itself when nothing else is on it", () => {
    const open = [trip("a", "2026-10-29T08:00:00Z", "2026-11-03T09:00:00Z")];
    expect(shape(withRoadTrips(days, open, { end, more: false, tz: "UTC" }))[0]).toEqual(["2026-10-31", ["a"], 0]);
  });
  it("the day is the day in the zone times are shown in", () => {
    const late = [trip("a", "2026-10-02T08:00:00Z", "2026-10-05T03:00:00Z")];
    expect(shape(withRoadTrips([], late, { end, more: false, tz: "America/Chicago" }))).toEqual([["2026-10-04", ["a"], 0]]);
  });
  it("a trip on a day behind Show more waits there too", () => {
    const old = [trip("a", "2026-10-01T08:00:00Z", "2026-10-02T09:00:00Z"), trip("b", "2026-10-03T08:00:00Z", "2026-10-05T09:00:00Z")];
    expect(shape(withRoadTrips(days.slice(0, 2), old, { end, more: true, tz: "UTC" }))).toEqual([["2026-10-06", [], 1], ["2026-10-05", ["b"], 0], ["2026-10-04", [], 1]]);
  });
});
