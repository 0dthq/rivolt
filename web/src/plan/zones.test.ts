import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stopTime, tripDay } from "../lib/tripShare";
import { arrivalMs, formatWaypointTime } from "./format";
import { knownZone, plainClock, sameClock, tripClocks } from "./zones";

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
