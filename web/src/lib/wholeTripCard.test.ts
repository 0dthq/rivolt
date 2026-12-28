import { describe, expect, it } from "vitest";
import { receiptText } from "./tripReceipt";
import type { WholeTrip } from "./wholeTrip";
import { buildTripCard } from "./wholeTripCard";

const day = (o: object) => ({ date: "2026-10-03", drive_ids: [], charge_ids: [], miles: 0, estimated_cost: 0, plan_status: "none", plans: [], ...o });
const plan = (status: string) => ({ saved_trip_id: "s", name: "Secret Lake cabin", status, comparison: { status: "complete", stops: [], metrics: [
  { metric: "duration", planned: 281, actual: 312, reasons: [] }, { metric: "arrival_soc", planned: 46, actual: 38, reasons: [] }, { metric: "cost", planned: 24, actual: 29, reasons: [] }] } });
const T = {
  currency: "USD", in_progress: false, charging_min: 82, fast_min: 40, directions: {}, insights: [], trouble: [],
  trip: { trip_id: "trip_d1", started_at: "2026-10-03T14:00:00Z", ended_at: "2026-10-06T20:00:00Z", miles: 516, kwh_used: 215, cost: 55.44, unpriced_sessions: 1 },
  days: [day({ miles: 249, plan_status: "compared", plans: [plan("linked")] }), day({ miles: 0 }), day({ miles: 258 }), day({ miles: 9, plan_status: "compared", plans: [plan("suggested")] })],
} as unknown as WholeTrip;
const o = { model: "R1T", unit: "mi" as const, includeCost: false, cost: { text: "$55.44", estimated: true, notes: ["Includes $26.40 estimated", "1 charge has no price"] } };

describe("buildTripCard", () => {
  it("shows planned and actual time and arrival charge, rounded, for a confirmed plan only", () => {
    const m = buildTripCard(T, o);
    expect(m.lines).toEqual([
      { title: "DAY 1", right: "250 mi", sub: "", subRight: "" },
      { title: "Time", right: "5 h 10 min", sub: "Planned", subRight: "4 h 40 min" },
      { title: "Arrival charge", right: "38%", sub: "Planned", subRight: "46%" },
      { title: "DAY 3", right: "260 mi", sub: "No plan saved", subRight: "" },
      { title: "DAY 4", right: "10 mi", sub: "", subRight: "" },
    ]);
    expect(m.big).toEqual(["515 mi", "4 days"]);
  });
  it("names no place or plan, and carries no route", () => {
    const m = buildTripCard(T, { ...o, includeCost: true });
    expect(receiptText(m)).not.toMatch(/Secret|cabin/);
    expect(m.sketch).toBeNull();
  });
  it("has a cost only when asked, marked as an estimate in words", () => {
    expect(buildTripCard(T, o).cost).toBeNull();
    const c = buildTripCard(T, { ...o, includeCost: true }).cost!;
    expect(c).toEqual({ label: "Priced charges (part estimate)", value: "$55.44" });
    expect(buildTripCard(T, { ...o, includeCost: true, cost: { text: "$9.00", estimated: true, notes: ["Estimated"] } }).cost!.label).toBe("Charging cost (estimate)");
  });
});
