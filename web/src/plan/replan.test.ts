import { describe, expect, it } from "vitest";
import type { SavedTripActive, TripPlanMultidayDay, TripPlanMultidayRequest } from "../lib/api";
import { backupRequest, mergeReplan, replanRequest } from "./replan";

const pt = (label: string) => ({ lat: 1, lon: 2, label });
const base: TripPlanMultidayRequest = {
  vehicle_id: "v1",
  starting_soc: 90,
  start_at: "2026-10-20T13:00:00Z",
  tz: "America/Chicago",
  origin: pt("A"),
  days: [
    { vias: [pt("v1"), pt("v2")], end: pt("N1"), depart_at: "2026-10-20T13:00:00Z", overnight: { l2_kw: 7, until: "08:00", max_soc_pct: 80, name: "N1" } },
    { end: pt("N2"), overnight: { l2_kw: 7, until: "08:00", max_soc_pct: 80, name: "N2" } },
    { end: pt("Z") },
  ],
};
const active = (over: Partial<SavedTripActive>): SavedTripActive => ({
  version: 1, saved_trip_id: "s", kind: "multiday", day_count: 3, state: "active", current_day: 1, remaining_days: 3,
  position: { lat: 1, lon: 2, soc: 61, at: "2026-10-20T16:00:00Z" }, phase: "driving", ...over,
});

describe("replanRequest", () => {
  it("plans from the truck, dropping the vias already passed and the truck and charge it was first planned with", () => {
    const r = replanRequest(base, active({ vias_passed: [1] }), new Date("2026-10-20T16:05:00Z"))!;
    expect(r.fromDay).toBe(1);
    expect(r.passed).toEqual(["v1"]);
    expect(r.req.origin_from_vehicle).toBe(true);
    expect(r.req.days[0].vias).toEqual([pt("v2")]);
    expect(r.req.days[0].depart_at).toBeUndefined();
    expect(r.req).not.toHaveProperty("vehicle_id");
    expect(r.req).not.toHaveProperty("starting_soc");
    expect(r.req.start_at).toBe("2026-10-20T16:05:00.000Z");
    expect(r.soc).toBe(61);
  });
  it("on the night, starts the next day when it leaves with the projected charge", () => {
    const r = replanRequest(base, active({ phase: "overnight", next_day: 2, next_depart_at: "2026-10-21T13:00:00Z", projected_soc: 80 }))!;
    expect(r.fromDay).toBe(2);
    expect(r.req.days).toHaveLength(2);
    expect(r.req.start_at).toBe("2026-10-21T13:00:00Z");
    expect(r.req.starting_soc).toBe(80);
    expect(r.soc).toBe(80);
  });
  it("has nothing to plan when no day is current", () => {
    expect(replanRequest(base, active({ current_day: null }))).toBeNull();
  });
});

describe("backupRequest", () => {
  const charger = { name: "Example City, NE - Mill Road - Tesla Supercharger", lat: 41.6, lon: -100.1, distance_m: 900 };
  const at = (lat: number, soc = 22) => ({ lat, lon: -100, soc, at: "2026-10-21T03:00:00Z" });
  const day = (index: number, lat: number, backup?: object) => ({ index, depart_at: `2026-10-2${index - 1}T13:00:00Z`, arrive_at: "", start: {}, end: { latitude: lat, longitude: -100 }, ...(backup ? { overnight_backup: { within_km: 48, ...backup } } : {}) }) as unknown as TripPlanMultidayDay;
  const days = [day(1, 41, { charger, needs_soc_pct: 12 }), day(2, 42, { charger: null }), day(3, 43)];
  const evening = new Date("2026-10-21T03:00:00Z");

  it("plans the next day with the backup first, from the truck's charge now, never the projected one", () => {
    const r = backupRequest(base, days, active({ phase: "overnight", next_day: 2, projected_soc: 80, position: at(41) }), evening)!;
    expect(r.fromDay).toBe(2);
    expect(r.req.days).toHaveLength(2);
    expect(r.req.days[0].vias).toEqual([{ lat: 41.6, lon: -100.1, label: charger.name }]);
    expect(r.req.start_at).toBe("2026-10-21T13:00:00Z");
    expect(r.req.origin_from_vehicle).toBe(true);
    expect(r.req).not.toHaveProperty("starting_soc");
    expect(r.req).not.toHaveProperty("vehicle_id");
    expect(r.name).toBe("Mill Road Supercharger");
    expect(r.short).toBe(false);
    expect(r.hookup).toBe(false);
    const camp = [{ ...days[0], overnight: { hookup: "50a" } } as unknown as TripPlanMultidayDay, ...days.slice(1)];
    expect(backupRequest(base, camp, active({ phase: "overnight", position: at(41) }), evening)?.hookup).toBe(true);
    expect(base.days[1].vias).toBeUndefined(); // the saved request is not touched
  });
  it("still offers it in the morning, after the saved departure, and leaves now", () => {
    const now = new Date("2026-10-21T14:30:00Z");
    const r = backupRequest(base, days, active({ current_day: 2, position: at(41, 9) }), now)!;
    expect(r.fromDay).toBe(2);
    expect(r.req.start_at).toBe(now.toISOString());
    expect(r.short).toBe(true);
  });
  it("offers it to someone who arrived before the planned time", () => {
    expect(backupRequest(base, days, active({ phase: "driving", position: at(41) }), evening)?.fromDay).toBe(2);
  });
  it("two nights at one hotel: the morning of day 2 plans day 2, its evening plans day 3", () => {
    const two = [day(1, 41, { charger }), day(2, 41, { charger }), day(3, 43)];
    expect(backupRequest(base, two, active({ current_day: 2, phase: "driving", position: at(41) }), evening)?.fromDay).toBe(2);
    expect(backupRequest(base, two, active({ current_day: 2, phase: "overnight", position: at(41) }), evening)?.fromDay).toBe(3);
  });
  it("offers nothing away from the hotel, with no backup, or with one the truck can't use", () => {
    expect(backupRequest(base, days, active({ position: at(41.5) }), evening)).toBeNull();
    expect(backupRequest(base, days, active({ current_day: 2, position: at(42) }), evening)).toBeNull();
    expect(backupRequest(base, days, active({ current_day: 3, position: at(43) }), evening)).toBeNull();
    expect(backupRequest(base, days, active({ position: null }), evening)).toBeNull();
    const teslaOnly = [day(1, 41, { charger: { ...charger, tesla_only: true } }), ...days.slice(1)];
    expect(backupRequest({ ...base, tesla_ok: false }, teslaOnly, active({ position: at(41) }), evening)).toBeNull();
    expect(backupRequest({ ...base, tesla_ok: true }, teslaOnly, active({ position: at(41) }), evening)).not.toBeNull();
    const old = [day(1, 41, { charger: { name: "x", distance_m: 5 } }), ...days.slice(1)];
    expect(backupRequest(base, old, active({ position: at(41) }), evening)).toBeNull();
  });
});

describe("mergeReplan", () => {
  const day = (index: number) => ({ index, plan: { Routes: [{ TotalDriveDistanceMeters: 100, TotalDriveDurationSec: 10, TotalChargingDurationSec: 1 }] } }) as unknown as TripPlanMultidayDay;
  it("keeps the earlier days and numbers the new ones from the day they replace", () => {
    const m = mergeReplan([day(1), day(2), day(3)], 2, { days: [day(1), day(2)], total: { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 }, failed_day: 2 });
    expect(m.days.map((d) => d.index)).toEqual([1, 2, 3]);
    expect(m.failed_day).toBe(3);
    expect(m.total.distance_meters).toBe(300);
  });
});
