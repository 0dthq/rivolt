import { describe, expect, it } from "vitest";
import { buildTripCard } from "../lib/wholeTripCard";
import { FULL_CARD } from "../lib/shareParts";
import type { WholeTrip } from "../lib/wholeTrip";
import { backupLine, overnightBackupLine, ownLine, ownNearLine } from "./stays";

const own = { at: "2026-11-03T18:00:00Z", max_power_kw: 120.4, unlisted: true };
const km = (n: number) => `${Math.round(n)} km`;

describe("the account's own past fast charge", () => {
  it("is dated, and says it isn't in the list only when that is so", () => {
    const now = new Date("2026-12-28T12:00:00Z");
    expect(ownLine(own, now)).toBe("You fast charged there on Nov 3, up to 120 kW. Not in Rivolt's charger list.");
    expect(ownLine({ ...own, unlisted: undefined }, now)).toBe("You fast charged there on Nov 3, up to 120 kW.");
    expect(ownLine(own, new Date("2027-02-01T12:00:00Z"))).toContain("on Nov 3, 2026,");
  });
  it("goes with the backup, which has no name when the list doesn't have it", () => {
    expect(backupLine({ charger: { lat: 1, lon: 2, distance_m: 5000, own }, within_km: 48 }, km, false)).toMatch(/^Backup: a fast charger, 5 km away\. You fast charged there on Nov 3/);
    expect(backupLine({ charger: { name: "Listed", lat: 1, lon: 2, distance_m: 5000 }, within_km: 48 }, km, false)).toBe("Backup: Listed, 5 km away.");
  });
  it("comes after what is said about a listed backup that is farther, and names the stop", () => {
    const now = new Date("2026-12-28T12:00:00Z");
    const b = (distance_m: number) => ({ charger: { name: "Listed", lat: 1, lon: 2, distance_m: 30000 }, own_near: { ...own, distance_m }, within_km: 48, needs_soc_pct: 20, reach: "short" as const });
    expect(ownNearLine(b(3000), km, now)).toBe("You also fast charged at a place 3 km from this stop on Nov 3, up to 120 kW. Not in Rivolt's charger list.");
    expect(ownNearLine(b(100), km, now)).toContain("at a place right next to this stop on Nov 3");
    expect(overnightBackupLine(b(3000), km, false)).toMatch(
      /^This charger isn't confirmed\. Backup: Listed, 30 km away\. You arrive with too little charge to reach it \(about 20% needed\)\. Charge more before this stop\. You also fast charged at a place 3 km from this stop on Nov 3/);
  });
  it("leaves a saved trip's backup marked as not listed, with no date", () => {
    const b = { charger: { lat: 1, lon: 2, distance_m: 5000 }, within_km: 48, needs_soc_pct: 10, reach: "ok" as const };
    expect(overnightBackupLine(b, km, false)).toBe("This charger isn't confirmed. Backup: a fast charger, 5 km away. Not in Rivolt's charger list. You arrive with enough charge to reach it (about 10% needed).");
    expect(backupLine({ charger: { entity_id: "x", lat: 1, lon: 2, distance_m: 5000 }, within_km: 48 }, km, false)).toBe("Backup: a fast charger, 5 km away.");
  });
  // The picture of a trip, with everything switched on, is the same with and without it.
  it("is never in a trip picture", () => {
    const plan = (extra: object) => ({ saved_trip_id: "s", name: "Trip", status: "linked", comparison: { status: "complete", stops: [], metrics: [] }, ...extra });
    const trip = (extra: object) => ({
      currency: "USD", in_progress: false, charging_min: 1, fast_min: 1, directions: {}, insights: [], trouble: [], ...extra,
      trip: { trip_id: "t", started_at: "2026-10-03T14:00:00Z", ended_at: "2026-10-04T20:00:00Z", miles: 100, kwh_used: 40, cost: 5, unpriced_sessions: 0 },
      days: [{ date: "2026-10-03", drive_ids: [], charge_ids: [], miles: 100, estimated_cost: 0, plan_status: "compared", plans: [plan(extra)], ...extra }],
    }) as unknown as WholeTrip;
    const o = { model: "R1T", unit: "mi" as const, parts: FULL_CARD, cost: { text: "$5", estimated: false, notes: [], complete: true } };
    const withOwn = trip({ overnight_backup: { charger: { lat: 1, lon: 2, distance_m: 5, own }, own_near: { ...own, distance_m: 3 }, within_km: 48 } });
    expect(buildTripCard(withOwn, o)).toEqual(buildTripCard(trip({}), o));
  });
});
