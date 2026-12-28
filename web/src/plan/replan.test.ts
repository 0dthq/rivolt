import { describe, expect, it } from "vitest";
import type { SavedTripActive, TripPlanMultidayDay, TripPlanMultidayRequest } from "../lib/api";
import { backupRequest, backupStart, mergeReplan, replanRequest, requestAfter } from "./replan";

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
    // 300 km west to east: v1 at 100 km, v2 at 200 km, the truck at 150 km.
    const at = (label: string, lon: number) => ({ lat: 0, lon, label });
    const road = { ...base, origin: at("A", 0), days: [{ ...base.days[0], vias: [at("v1", 0.9), at("v2", 1.8)], end: at("N1", 2.7) }, ...base.days.slice(1)] };
    // The server's numbers are of the saved days: [2] here would drop the wrong stop.
    const r = replanRequest(road, active({ vias_passed: [2], position: { lat: 0, lon: 1.35, soc: 61, at: "2026-10-20T16:00:00Z" } }), new Date("2026-10-20T16:05:00Z"))!;
    expect(r.fromDay).toBe(1);
    expect(r.passed).toEqual(["v1"]);
    expect(r.req.origin_from_vehicle).toBe(true);
    expect(r.req.days[0].vias).toEqual([at("v2", 1.8)]);
    expect(r.req.days[0].depart_at).toBeUndefined();
    expect(r.req).not.toHaveProperty("vehicle_id");
    expect(r.req).not.toHaveProperty("starting_soc");
    expect(r.req.start_at).toBe("2026-10-20T16:05:00.000Z");
    expect(r.soc).toBe(61);
  });
  it("keeps a stop that lies the other way while the truck is where the day starts, and drops it once the truck is on its way", () => {
    const at = (label: string, lon: number) => ({ lat: 0, lon, label });
    const saved = { ...base, days: [{ ...base.days[0], end: at("N1", 1) }, { end: at("N2", 3), vias: [at("A", 2)] }, base.days[2]] };
    // Planned again by way of a backup 16 km behind the hotel: the request to save has it, and the other days as they were.
    const sent = { ...saved, days: [{ end: at("N2", 3), vias: [at("backup", 0.85), at("A", 2)] }, base.days[2]] };
    const after = requestAfter(saved, 2, sent);
    expect(after.days.map((d) => d.vias?.map((v) => v.label))).toEqual([["v1", "v2"], ["backup", "A"], undefined]);
    expect(after.days[0]).toBe(saved.days[0]);
    const from = (lon: number) => replanRequest(after, active({ current_day: 2, vias_passed: [1], position: { lat: 0, lon, soc: 30, at: "2026-10-21T14:00:00Z" } }))!;
    expect(from(1.001).passed).toEqual([]);
    expect(from(1.5).passed).toEqual(["backup"]);
    expect(from(1.5).req.days[0].vias).toEqual([at("A", 2)]);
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

  it("plans the next day from the backup, charged there, with the day's own stops", () => {
    const r = backupRequest(base, days, active({ phase: "overnight", next_day: 2, projected_soc: 80, position: at(41) }), evening)!;
    expect(r.fromDay).toBe(2);
    expect(r.req.days).toHaveLength(2);
    expect(r.req.origin).toEqual({ lat: 41.6, lon: -100.1, label: charger.name });
    expect(r.req.starting_soc).toBe(80);
    expect(r.req.days[0].vias).toBeUndefined();
    expect(r.req.start_at).toBe("2026-10-21T13:00:00Z");
    expect(r.req).not.toHaveProperty("origin_from_vehicle");
    expect(r.req).not.toHaveProperty("vehicle_id");
    expect(r.name).toBe("Mill Road Supercharger");
    expect(r.short).toBe(false);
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
  it("a backup half a mile away: found in the evening, not asked again there the next morning", () => {
    const close = { ...charger, lat: 41.007, lon: -100, distance_m: 800 };
    const trip = [day(1, 41, { charger: close, needs_soc_pct: 6 }), ...days.slice(1)];
    const r = backupRequest(base, trip, active({ phase: "overnight", next_day: 2, projected_soc: 80, position: at(41) }), evening)!;
    expect(r.req.origin).toEqual({ lat: 41.007, lon: -100, label: charger.name });
    expect(r.req.starting_soc).toBe(80); // not the charge the hotel was to give, and not today's 22%
    expect(r.req.start_at).toBe("2026-10-21T13:00:00Z"); // the next morning, not tonight
    const after = [trip[0], { ...trip[1], start: { latitude: 41.007, longitude: -100, label: charger.name } }, trip[2]] as TripPlanMultidayDay[];
    const morning = active({ current_day: 2, phase: "driving", position: at(41.007, 80) });
    expect(backupRequest(base, after, morning, new Date("2026-10-21T12:50:00Z"))).toBeNull();
    expect(backupRequest(base, trip, morning, new Date("2026-10-21T12:50:00Z"))).not.toBeNull();
  });
  it("two nights at one hotel: the morning of day 2 plans day 2, its evening plans day 3", () => {
    const two = [day(1, 41, { charger }), day(2, 41, { charger }), day(3, 43)];
    expect(backupRequest(base, two, active({ current_day: 2, phase: "driving", position: at(41) }), evening)?.fromDay).toBe(2);
    expect(backupRequest(base, two, active({ current_day: 2, phase: "overnight", position: at(41) }), evening)?.fromDay).toBe(3);
  });
  it("two nights at one hotel, back early from a day out: plans the day after, not the one just driven", () => {
    const out = { ...day(2, 41, { charger }), depart_at: "2026-10-21T13:00:00Z", arrive_at: "2026-10-21T23:00:00Z" };
    const at41 = active({ current_day: 2, phase: "driving", position: at(41) });
    expect(backupRequest(base, [day(1, 41, { charger }), out, day(3, 43)], at41, new Date("2026-10-21T21:30:00Z"))?.fromDay).toBe(3);
    expect(backupRequest(base, [day(1, 41, { charger }), out, day(3, 43)], at41, new Date("2026-10-21T14:00:00Z"))?.fromDay).toBe(2);
  });
  it("leaves with the night's own limit when it is lower, and never with less than the truck has", () => {
    const low = { ...base, days: [{ ...base.days[0], overnight: { l2_kw: 7, until: "08:00", max_soc_pct: 70, name: "N1" } }, ...base.days.slice(1)] };
    expect(backupRequest(low, days, active({ position: at(41) }), evening)?.soc).toBe(70);
    expect(backupRequest(base, days, active({ position: at(41, 86) }), evening)?.req.starting_soc).toBe(86);
  });
  it("keeps the day's stops, and is not a plan from the truck even when the last one was", () => {
    const stops = { ...base, origin_from_vehicle: true, days: [base.days[0], { ...base.days[1], vias: [pt("s1")] }, base.days[2]] };
    const r = backupRequest(stops, days, active({ position: at(41) }), evening)!;
    expect(r.req.days[0].vias).toEqual([pt("s1")]);
    expect(r.req).not.toHaveProperty("origin_from_vehicle");
  });
  it("is found again in the days, for a day that starts at the backup only", () => {
    const from = (label: string, lat = 41.6) => ({ ...days[1], start: { latitude: lat, longitude: -100.1, label } });
    expect(backupStart(days[0], from(charger.name))?.name).toBe("Mill Road Supercharger");
    expect(backupStart(days[0], from("Current location"))).toBeNull(); // the truck itself, parked at the backup
    expect(backupStart(days[0], from(charger.name, 41.7))).toBeNull();
    expect(backupStart(days[0], days[1])).toBeNull();
    expect(backupStart(undefined, from(charger.name))).toBeNull();
    const unnamed = day(1, 41, { charger: { ...charger, name: undefined } });
    const r = backupRequest(base, [unnamed, ...days.slice(1)], active({ position: at(41) }), evening)!;
    expect(backupStart(unnamed, from(r.req.origin.label!))?.name).toBe("the backup fast charger");
  });
  it("is not read into a normal trip whose hotel is its own backup (one listing with Level 2 and a fast charger)", () => {
    const inn = { ...day(1, 41, { charger: { ...charger, name: "Sample Inn", lat: 41, distance_m: 0 } }), end: { latitude: 41, longitude: -100, label: "Sample Inn" } };
    const next = (label: string) => ({ ...days[1], start: { latitude: 41, longitude: charger.lon, label } });
    expect(backupStart(inn, next("Sample Inn"))).toBeNull();
    // Reported as not working, the re-planned day is told apart from it, and is not asked about again.
    const r = backupRequest(base, [inn, ...days.slice(1)], active({ position: at(41) }), evening)!;
    expect(r.name).toBe("the backup fast charger");
    expect(r.req.origin.label).toBe("Backup fast charger");
    expect(backupStart(inn, next(r.req.origin.label!))?.name).toBe("the backup fast charger");
    expect(backupRequest(base, [inn, next(r.req.origin.label!), ...days.slice(2)], active({ position: at(41) }), evening)).toBeNull();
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
