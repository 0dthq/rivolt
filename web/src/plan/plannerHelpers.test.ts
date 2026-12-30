import { describe, expect, it } from "vitest";
import { ApiError, type SavedTripInputs } from "../lib/api";
import { collectInputs, incompletePlan, inputsToStore, type FormFields, nextLocalOccurrence, planErrorCopy, readLastTrip, replanFromWords, retryAfterReconnect, storedPlace, truckStartLabel, writeLastTrip } from "./plannerHelpers";

describe("planErrorCopy", () => {
  it("names the wait on a quota error", () => {
    const c = planErrorCopy(new ApiError(429, { error: "slow down", class: "plan_quota", retry_after_sec: 600 }));
    expect(c.title).toBe("You've planned a lot in the last hour.");
    expect(c.detail).toContain("about 10 minutes");
  });
  it("says what is missing when the truck's charge is unknown", () => {
    expect(planErrorCopy(new ApiError(400, { error: "vehicle, starting SoC, and pack capacity required" })).title).toBe(
      "We don't know your truck's current charge.",
    );
  });
  it("says a truck must be connected when none is linked, even with a starting charge typed", () => {
    const c = planErrorCopy(new ApiError(400, { error: "vehicle_id required (no vehicle linked to this user)" }));
    expect(c.title).toBe("Connect your Rivian to plan a trip.");
    expect(c.detail).toContain("needs a connected truck");
    expect(c.detail).not.toMatch(/enter a starting charge/i);
  });
  it("tells too many days from too many stops", () => {
    expect(planErrorCopy(new ApiError(400, { error: "at most 10 days" })).title).toBe("Trips are limited to 10 days.");
    expect(planErrorCopy(new ApiError(400, { error: "day 2 has more than 10 waypoints" })).detail).toContain("remove a via");
  });
  it("blames the network, not the trip, when the request never arrived", () => {
    expect(planErrorCopy(new TypeError("Failed to fetch")).title).toBe("We couldn't reach Rivolt.");
  });
  it("names Rivian only when the server says the call to Rivian failed", () => {
    for (const cls of ["transient", "outage"]) expect(planErrorCopy(new ApiError(502, { error: "x", class: cls })).title).toBe("Rivian's planner isn't answering right now.");
    expect(planErrorCopy(new ApiError(503, { error: "x", class: "route_service" })).title).toBe("Our route service isn't answering right now.");
    expect(planErrorCopy(new ApiError(502, "bad gateway")).title).toBe("The planner isn't answering right now.");
    expect(planErrorCopy(new Error("?")).title).toBe("The planner isn't answering right now.");
  });
  it("says the same for a day of a longer trip", () => {
    const day2 = (error_class?: string) => incompletePlan({ days: [{ index: 1 }], total: {}, failed_day: 2, error_class } as never, 3)?.message;
    expect(day2("outage")).toBe("Day 2 couldn't be planned: Rivian's planner isn't answering right now.");
    expect(day2("route_service")).toBe("Day 2 couldn't be planned: Our route service isn't answering right now.");
    expect(day2("busy")).toBe("Day 2 couldn't be planned: Rivolt is still working on your other requests.");
    expect(day2("too_long")).toBe("Day 2 couldn't be planned: Planning took too long, try again.");
    expect(day2()).toBe("Day 2 couldn't be planned: The planner didn't return a route.");
  });
  it("says reconnecting, not an outage, on a 503 that says when to retry (the vehicle's owner did not answer)", () => {
    const e = new ApiError(503, { error: "the vehicle's owner did not answer", class: "outage" });
    e.retryAfter = 5;
    const c = planErrorCopy(e);
    expect(c.title).toBe("Reconnecting to Rivian.");
    expect(c.detail).toContain("Try again in a moment");
    expect(c.detail).not.toMatch(/Rivian|minutes/);
  });
  it("says Rivolt is busy, not reconnecting, when the account's other calls hold the slots", () => {
    const e = Object.assign(new ApiError(503, { error: "x", class: "busy" }), { retryAfter: 5 });
    expect(planErrorCopy(e)).toEqual({ title: "Rivolt is still working on your other requests.", detail: "Nothing is wrong with your trip. Try again in a moment." });
  });
  it("keeps the planner copy for a 503 without Retry-After (a Rivian outage or a pause)", () => {
    expect(planErrorCopy(new ApiError(503, { error: "outage", class: "outage" })).title).toBe("Rivian's planner isn't answering right now.");
  });
});

describe("retryAfterReconnect", () => {
  const reconnecting = (ra: number, cls = "outage") => Object.assign(new ApiError(503, { error: "the vehicle's owner did not answer", class: cls }), { retryAfter: ra });
  // Refused `times` times, then the plan; `took` is how long each call took. What was waited and how often it ran.
  const run = async (err: ApiError, times: number, took = 50) => {
    const waits: number[] = [];
    let n = 0;
    let clock = 0;
    const got = await retryAfterReconnect(async () => { clock += took; if (n++ < times) throw err; return "plan"; }, async (ms) => void waits.push(ms), () => clock).catch((e) => e);
    return { got, n, waits };
  };
  it("asks again after a second when the truck's owner refused at once: it is moving", async () => {
    expect(await run(reconnecting(5), 1)).toEqual({ got: "plan", n: 2, waits: [1000] });
    expect(await run(reconnecting(5), 3)).toEqual({ got: "plan", n: 4, waits: [1000, 1500, 2500] });
    const gone = await run(reconnecting(5), 9);
    expect(gone).toMatchObject({ got: { status: 503 }, n: 4, waits: [1000, 1500, 2500] });
    expect(await run(reconnecting(1), 9)).toMatchObject({ n: 2, waits: [1000] });
  });
  it("asks once, after Retry-After, when the refusal was slow, is the account's own calls, or says longer", async () => {
    expect(await run(reconnecting(5), 9, 20_000)).toMatchObject({ n: 2, waits: [5000] });
    expect(await run(reconnecting(5, "busy"), 9)).toMatchObject({ n: 2, waits: [5000] });
    expect(await run(reconnecting(60), 9)).toMatchObject({ n: 2, waits: [10_000] });
  });
  it("stops the early tries at the first refusal that is not a quick one", async () => {
    // Refused at once, then by an owner that is slow or asks for longer: no third call.
    const then = async (second: ApiError, took: number) => {
      const calls: [ApiError, number][] = [[reconnecting(5), 50], [second, took]];
      let n = 0;
      let clock = 0;
      const got = await retryAfterReconnect(async () => { const [err, ms] = calls[Math.min(n++, 1)]; clock += ms; throw err; }, async () => {}, () => clock).catch((e) => e);
      return { got, n };
    };
    for (const [second, took] of [[reconnecting(5), 28_000], [reconnecting(30), 50], [reconnecting(5, "busy"), 50]] as const) {
      expect(await then(second, took)).toEqual({ got: second, n: 2 });
    }
  });
  it("does not retry other errors", async () => {
    expect(await run(new ApiError(503, "outage"), 9)).toMatchObject({ n: 1, waits: [] });
  });
});

describe("saved multi-day plans", () => {
  it("recognises the saved shape and sums day totals", async () => {
    const { isSavedMultiday } = await import("../lib/api");
    const { totalsOf } = await import("./plannerHelpers");
    expect(isSavedMultiday({ kind: "multiday", days: [] })).toBe(true);
    expect(isSavedMultiday({ Routes: [] })).toBe(false);
    expect(isSavedMultiday(undefined)).toBe(false);
    const day = (m: number) => ({ plan: { Routes: [{ TotalDriveDistanceMeters: m, TotalDriveDurationSec: 10, TotalChargingDurationSec: 5 }] } }) as never;
    expect(totalsOf([day(100), day(250), { plan: {} } as never])).toEqual({ distance_meters: 350, drive_duration_sec: 20, charging_duration_sec: 10 });
  });
});

describe("collectInputs: the night's hookup", () => {
  it("is saved with the night, so a reload knows which hookup the 7.2 kW was", () => {
    const pt = (label: string, lat: number, lon: number) => ({ lat, lon, label });
    const saved = collectInputs({
      origin: pt("A", 1, 1),
      destination: pt("B", 2, 2),
      extraStops: [pt("Mono Lake Campground", 37.99, -119.11)],
      overnightFlags: [true],
      maxOvernightSoCPct: 80,
      overnightL2Kw: 7.2,
      overnightDepartureLocal: "08:00",
      overnightSettings: [{ lat: 37.99, lon: -119.11, until: "08:00", l2_kw: 7.2, max_soc_pct: 80, hookup: "nema_14_50" }],
      targetSoc: "20",
      startingSoc: "",
      driveMode: "EVERYDAY",
      hasAdapter: false,
      departureAt: "",
      departureClock: "start",
    });
    expect(saved.overnight_settings).toEqual([{ lat: 37.99, lon: -119.11, until: "08:00", l2_kw: 7.2, max_soc_pct: 80, hookup: "nema_14_50" }]);
  });
});

describe("truckStartLabel", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");
  it("a recent fix is where the truck is", () => {
    expect(truckStartLabel({ at: "2026-12-12T17:00:00Z" }, now)).toBe("Current vehicle position");
  });
  it("an old fix the truck has not driven away from says where it was parked and when it was last seen", () => {
    expect(truckStartLabel({ at: "2026-12-09T17:00:00Z", last_known: true }, now)).toBe("Parked truck, last seen 3 d ago");
    expect(truckStartLabel({ at: "2026-12-11T22:00:00Z", last_known: true }, now)).toBe("Parked truck, last seen 20 h ago");
  });
});

describe("replanFromWords", () => {
  const now = Date.parse("2026-12-12T18:00:00Z");
  it("a recent reading says the time of day", () => {
    expect(replanFromWords({ soc: 61.4, at: "2026-12-12T17:40:00Z" }, now)).toMatch(/^from your truck at 61%, as of \d{1,2}:40/);
  });
  it("a last-known spot says it was parked and how long ago, not a time of day", () => {
    expect(replanFromWords({ soc: 66, at: "2026-12-09T17:00:00Z", last_known: true }, now)).toBe("from where your truck was parked at 66%, last seen 3 d ago");
  });
});

describe("storedPlace", () => {
  it("keeps a last-known truck start without its age, and every other place as it is", () => {
    expect(storedPlace({ lat: 1, lon: 2, label: "Parked truck, last seen 3 d ago" })).toEqual({ lat: 1, lon: 2, label: "Parked truck" });
    expect(storedPlace({ lat: 1, lon: 2, label: "Current vehicle position" }).label).toBe("Current vehicle position");
    expect(storedPlace({ lat: 1, lon: 2, label: "Parked truck stop, Barstow" }).label).toBe("Parked truck stop, Barstow");
  });
  it("is what the last trip remembers", () => {
    const pt = (label: string) => ({ lat: 1, lon: 2, label });
    writeLastTrip({ origin: pt("Parked truck, last seen 20 h ago"), destination: pt("Reno"), extraStops: [] } as unknown as Parameters<typeof writeLastTrip>[0]);
    expect(readLastTrip()?.origin.label).toBe("Parked truck");
  });
});

describe("nextLocalOccurrence", () => {
  const at = (h: number, m: number, s = 0) => new Date(2026, 11, 31, h, m, s);
  it("is today for a time still to come", () => {
    expect(nextLocalOccurrence("14:05", at(10, 40))).toBe("2026-12-31T14:05");
    expect(nextLocalOccurrence("23:55", at(0, 0))).toBe("2026-12-31T23:55");
  });
  it("is tomorrow for a time that has passed, over a month and year end", () => {
    expect(nextLocalOccurrence("10:35", at(10, 40))).toBe("2027-01-01T10:35");
    expect(nextLocalOccurrence("00:00", at(23, 59))).toBe("2027-01-01T00:00");
  });
  it("is tomorrow for the current minute, as on the server", () => {
    expect(nextLocalOccurrence("10:40", at(10, 40, 30))).toBe("2027-01-01T10:40");
    expect(nextLocalOccurrence("10:41", at(10, 40, 30))).toBe("2026-12-31T10:41");
  });
});

describe("inputsToStore", () => {
  const place = (label: string) => ({ lat: 1, lon: 2, label });
  const fields: FormFields = { origin: place("A"), destination: place("B"), stops: [], truck: ["20", "", "EVERYDAY", false], roads: {}, departure: ["", "yours"], nights: [] };
  const form = { origin: place("A"), destination: place("B"), extra_stops: [], target_soc: "20", starting_soc: "", drive_mode: "EVERYDAY", has_adapter: false, departure_at: "" } as SavedTripInputs;
  const inputs = { origin: place("A"), destination: place("B"), drive_mode: "SPORT", departure_at: "2027-01-01T08:00", departure_local: "2027-01-01T08:00", later: 7 } as unknown as SavedTripInputs;

  it("stores the form when no saved trip was opened", () => {
    expect(inputsToStore(null, fields, form)).toEqual(form);
  });
  it("leaves an untouched trip as it was, to the byte", () => {
    expect(JSON.stringify(inputsToStore({ inputs, fields }, fields, form))).toBe(JSON.stringify(inputs));
  });
  it("writes a changed group whole, drops what it no longer has, and leaves the others", () => {
    const now = { ...fields, departure: ["", "start"] };
    expect(inputsToStore({ inputs, fields }, now, form)).toEqual({ origin: place("A"), destination: place("B"), drive_mode: "SPORT", departure_at: "", later: 7 });
    const truck = { ...fields, truck: ["30", "", "EVERYDAY", false] };
    expect(inputsToStore({ inputs, fields }, truck, { ...form, target_soc: "30" })).toEqual({ ...inputs, target_soc: "30", starting_soc: "", drive_mode: "EVERYDAY", has_adapter: false });
  });
});
