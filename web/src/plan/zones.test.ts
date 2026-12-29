import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopTime, tripDay } from "../lib/tripShare";
import { arrivalMs, formatWaypointTime } from "./format";
import { collectInputs, nextLocalOccurrence } from "./plannerHelpers";
import { bookingDeepLink } from "../map/tripPure";
import { departureWire, departureZoneName, knownZone, plainClock, sameClock, tripClocks, wallMs, wallOf } from "./zones";

const at = (iso: string) => new Date(iso).getTime();
const flat = (s: string) => s.replace(/\s/g, " ");
const own = process.env.TZ;
const viewer = (zone: string) => {
  process.env.TZ = zone;
  expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone); // else the test proves nothing
};
beforeEach(() => viewer("America/Chicago"));
afterEach(() => {
  if (own === undefined) delete process.env.TZ;
  else process.env.TZ = own;
});

const LEAVE = at("2026-11-14T15:00:00Z");
const ARRIVE = at("2026-11-14T23:40:00Z");
const say = (zones: Parameters<typeof tripClocks>[0], leave = LEAVE, arrive = ARRIVE) => {
  const c = tripClocks(zones, arrive);
  return [flat(c.depart(leave, "numeric")), flat(c.arrive(arrive, "numeric"))];
};

describe("the clocks of a planned trip", () => {
  it("names both zones when the trip crosses into another", () => {
    expect(say({ arrive: "America/Los_Angeles" })).toEqual(["9:00 AM CST", "3:40 PM PST"]);
    viewer("America/Los_Angeles");
    expect(say({ arrive: "America/Chicago" })).toEqual(["7:00 AM PST", "5:40 PM CST"]);
  });
  it("adds nothing when the trip stays on the viewer's clock", () => {
    expect(say({ arrive: "America/Chicago" })).toEqual(["9:00 AM", "5:40 PM"]);
    expect(say({ arrive: "America/Indiana/Knox" })).toEqual(["9:00 AM", "5:40 PM"]); // another name, the same clock
    expect(say(undefined)).toEqual(["9:00 AM", "5:40 PM"]);
  });
  it("names the zone of a day that stays in another zone than the viewer's", () => {
    expect(say({ depart: "America/Los_Angeles", arrive: "America/Los_Angeles" })).toEqual(["7:00 AM PST", "3:40 PM PST"]);
  });
  it("names both on the day that comes back to the viewer's zone", () => {
    expect(say({ depart: "America/Los_Angeles", arrive: "America/Chicago" })).toEqual(["7:00 AM PST", "5:40 PM CST"]);
  });
  it("compares the clocks at that moment: Phoenix is on Los Angeles time in summer only", () => {
    viewer("America/Los_Angeles");
    expect(say({ arrive: "America/Phoenix" }, at("2026-07-14T15:00:00Z"), at("2026-07-14T20:00:00Z"))).toEqual(["8:00 AM", "1:00 PM"]);
    expect(say({ arrive: "America/Phoenix" })).toEqual(["7:00 AM PST", "4:40 PM MST"]);
  });
  it("keeps the viewer's clock for a zone that is missing, empty or unknown", () => {
    for (const arrive of [undefined, "", "Mars/Olympus"]) expect(say({ arrive })).toEqual(["9:00 AM", "5:40 PM"]);
    expect(knownZone("Mars/Olympus")).toBeUndefined();
    expect(sameClock(ARRIVE, "Mars/Olympus", undefined)).toBe(true);
  });
  it("names a zone that is off by half an hour more", () => {
    expect(say({ arrive: "Australia/Adelaide" })[1]).toMatch(/^10:10 AM \S+/);
  });
});

describe("the times of a route", () => {
  const w = (o: object) => o as never;
  it("shifts, rounds and writes on the given clock", () => {
    expect(flat(formatWaypointTime("2026-11-14T23:39:40Z", 0, true))).toBe("05:40 PM");
    expect(flat(formatWaypointTime("2026-11-14T23:39:40Z", 60_000))).toBe("05:40 PM");
    expect(flat(formatWaypointTime("2026-11-14T23:40:00Z", 0, true, tripClocks({ arrive: "America/Los_Angeles" }, ARRIVE).arrive))).toBe("03:40 PM PST");
    expect(formatWaypointTime(undefined, 0)).toBe("");
    expect(flat(plainClock(ARRIVE))).toBe("05:40 PM");
  });
  it("falls back to the departure plus the trip time when Rivian gives no arrival", () => {
    const route = { TotalTripDurationSec: 3600 };
    expect(arrivalMs(route, w({ DepartureTimeUTC: "2026-11-14T15:00:00Z" }), w({}), 60_000)).toBe(LEAVE + 3_660_000);
    expect(arrivalMs(route, w({}), w({ ArrivalTimeUTC: "2026-11-14T23:40:00Z" }), 0)).toBe(ARRIVE);
    expect(arrivalMs({ TotalTripDurationSec: 0 }, undefined, undefined, 0)).toBeNull();
  });
});

describe("a shared trip's times", () => {
  const stop = { time: "10:40", zone: "PST", day: 1 };
  it("names the trip's zone unless its clock is always the reader's own", () => {
    expect(flat(stopTime(stop, "America/Los_Angeles"))).toBe("10:40 AM PST");
    expect(flat(stopTime({ ...stop, zone: "CST" }, "America/Chicago"))).toBe("10:40 AM");
    expect(flat(stopTime(stop, undefined))).toBe("10:40 AM PST");
    viewer("America/Los_Angeles"); // reads as Phoenix in summer only
    expect(flat(stopTime({ ...stop, zone: "MST" }, "America/Phoenix"))).toBe("10:40 AM MST");
  });
  it("says the day from the second on, once a line", () => {
    const later = { time: "00:15", zone: "PST", day: 2 };
    expect(flat(stopTime(later, "America/Los_Angeles"))).toBe("12:15 AM PST on day 2");
    expect(flat(stopTime(later, "America/Los_Angeles", 2))).toBe("12:15 AM PST");
  });
  it("the day the plan was saved is the day it was there", () => {
    expect(tripDay("2026-11-14T05:00:00Z", "America/Los_Angeles")).toBe("Nov 13, 2026");
    expect(tripDay("2026-11-14T15:00:00Z", undefined)).toBe("Nov 14, 2026");
  });
});

// The moments are the server's, in internal/api/trip_zones_test.go: the form shows the plan at the moment the server used.
describe("a departure on the start's clock", () => {
  it.each([
    ["an ordinary day", "2026-10-24T08:00", "2026-10-24T14:00:00Z"],
    ["the morning the clocks go back", "2026-11-01T08:00", "2026-11-01T15:00:00Z"],
    ["the morning they go forward", "2027-03-14T08:00", "2027-03-14T14:00:00Z"],
    ["a time they skip", "2027-03-14T02:30", "2027-03-14T09:30:00Z"],
    ["a time they show twice", "2026-11-01T01:30", "2026-11-01T07:30:00Z"],
  ])("%s", (_, wall, want) => {
    expect(wallMs(wall, "America/Denver")).toBe(at(want));
  });
  it("reads a zone's clock, and a zone that is not known as the viewer's own", () => {
    expect(wallOf(at("2026-10-24T14:00:00Z"), "America/Denver")).toBe("2026-10-24T08:00");
    expect(wallOf(at("2026-10-24T05:00:00Z"), undefined)).toBe("2026-10-24T00:00");
    expect(wallMs("2026-10-24T08:00", undefined)).toBe(at("2026-10-24T13:00:00Z"));
    expect(wallMs("", "America/Denver")).toBeNaN();
  });
  it("goes to the server as the clock reads; one from an older save goes as the moment it always was", () => {
    expect(departureWire("2026-10-24T08:00", "start", "America/Denver")).toEqual({ at: "2026-10-24T14:00:00.000Z", local: "2026-10-24T08:00" });
    expect(departureWire("2026-10-24T08:00", "start", undefined)).toEqual({ at: "2026-10-24T13:00:00.000Z", local: "2026-10-24T08:00" });
    expect(departureWire("2026-10-24T08:00", "yours", "America/Denver")).toEqual({ at: "2026-10-24T13:00:00.000Z" });
    expect(departureWire("", "start", "America/Denver")).toBeNull();
  });
  it("names the zone only when the start's clock and the viewer's differ then", () => {
    expect(departureZoneName("2026-10-24T08:00", "start", "America/Denver")).toBe("MDT");
    expect(departureZoneName("2026-10-24T08:00", "yours", "America/Denver")).toBe("CDT");
    expect(departureZoneName("2026-10-24T08:00", "start", "America/Menominee")).toBe("");
    expect(departureZoneName("2026-10-24T08:00", "start", undefined)).toBe("");
    expect(departureZoneName("", "start", "America/Denver")).toBe("");
    viewer("America/Los_Angeles"); // agrees with Phoenix in summer, not in winter
    expect(departureZoneName("2026-10-24T08:00", "start", "America/Phoenix")).toBe("");
    expect(departureZoneName("2026-12-24T08:00", "start", "America/Phoenix")).toBe("MST");
  });
  it("a time with no date is the next one on that clock", () => {
    const now = new Date("2026-10-24T13:30:00Z"); // 08:30 in Chicago, 07:30 in Denver
    expect(nextLocalOccurrence("08:00", now)).toBe("2026-10-25T08:00");
    expect(nextLocalOccurrence("08:00", now, "America/Denver")).toBe("2026-10-24T08:00");
  });
  it("is saved with its zone, beside the same moment on the phone's clock for an installed app", () => {
    const p = { lat: 1, lon: 1, label: "A" };
    const save = (departureClock: "start" | "yours", startZone?: string) => {
      const { departure_at, departure_local, departure_tz } = collectInputs({
        origin: p, destination: p, extraStops: [], overnightFlags: [], maxOvernightSoCPct: 80, overnightL2Kw: 7, overnightDepartureLocal: "08:00",
        overnightSettings: [], targetSoc: "", startingSoc: "", driveMode: "EVERYDAY", hasAdapter: false, departureAt: "2026-10-24T08:00", departureClock, startZone,
      });
      return { departure_at, departure_local, departure_tz };
    };
    expect(save("start", "America/Denver")).toEqual({ departure_at: "2026-10-24T09:00", departure_local: "2026-10-24T08:00", departure_tz: "America/Denver" });
    expect(save("start")).toEqual({ departure_at: "2026-10-24T08:00", departure_local: "2026-10-24T08:00", departure_tz: undefined });
    expect(save("yours", "America/Denver")).toEqual({ departure_at: "2026-10-24T08:00", departure_local: undefined, departure_tz: undefined });
  });
  it("a hotel is looked up for the day it is at the start", () => {
    const link = (zone?: string) => new URL(bookingDeepLink({ name: "Example Inn", lat: 1, lon: 1 } as never, "2026-10-24T05:30:00Z", zone)).searchParams;
    expect([link().get("checkin"), link().get("checkout")]).toEqual(["2026-10-24", "2026-10-25"]);
    expect([link("America/Denver").get("checkin"), link("America/Denver").get("checkout")]).toEqual(["2026-10-23", "2026-10-24"]);
  });
});

describe("a stop whose zone is not known", () => {
  it("has its time named, and so do the other times of the trip", () => {
    const c = tripClocks({ depart: "America/Chicago", arrive: "America/Chicago" }, ARRIVE, ["America/Chicago", undefined]);
    expect(c.at(undefined)(ARRIVE)).toMatch(/[A-Z]{2,4}T$|GMT/);
  });
});
