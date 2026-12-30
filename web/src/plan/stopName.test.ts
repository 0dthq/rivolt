import { describe, expect, it } from "vitest";
import type { TripPlan, TripRoute, TripWeatherAdjustment } from "../lib/api";
import { rememberPlanned, stopName } from "./sendTrip";
import { unreachableLine } from "./unreachable";
import { lowPointPlace } from "./WeatherAdjustmentChip";

const wp = (lat: number, extra: object = {}) => ({ Latitude: lat, Longitude: -97, Name: "", Source: "via", ...extra });
const place = (lat: number, label: string, p?: string) => ({ lat, lon: -97, label, place: p });
const planned = (stop: ReturnType<typeof place>) => {
  const route = { Waypoints: [] } as unknown as TripRoute;
  rememberPlanned([route], { places: [place(33, "Dallas, TX"), stop, place(38, "Wichita, KS")], target: "", avoidAdapter: false });
  return route;
};

describe("stopName", () => {
  it("names a stop the person added by its place", () => {
    expect(stopName(planned(place(35, "Guthrie, OK", "Guthrie")), wp(35.001))).toBe("Guthrie");
  });
  it("shows an exact address as the ends do: its city, without the house number", () => {
    expect(stopName(planned(place(35, "500 South Main St, Guthrie, OK")), wp(35))).toBe("Guthrie");
  });
  it("has no name for a dropped pin, a stop too far from any place, or a plan that was never recorded", () => {
    expect(stopName(planned(place(35, "A place you chose")), wp(35))).toBe("");
    expect(stopName(planned(place(35, "Guthrie, OK")), wp(35.1))).toBe("");
    expect(stopName({ Waypoints: [] } as unknown as TripRoute, wp(35))).toBe("");
  });
  it("keeps the planner's own name, and gives a planner's stop no place of the person's", () => {
    const route = planned(place(35, "Guthrie, OK"));
    expect(stopName(route, wp(35, { Name: "Iowa 80" }))).toBe("Iowa 80");
    expect(stopName(route, wp(35, { Source: "planner" }))).toBe("");
  });
});

describe("the warnings about an added stop", () => {
  const made = (label: string) => {
    const route = { Waypoints: [wp(33, { Source: "origin" }), wp(35), wp(38, { Source: "destination" })] } as unknown as TripRoute;
    rememberPlanned([route], { places: [place(33, "Dallas, TX"), place(35, label), place(38, "Wichita, KS")], target: "", avoidAdapter: false });
    return route;
  };
  const adj = { unreachable: { waypoint: 1, cause: "cold" } } as unknown as TripWeatherAdjustment;
  it("names it where it can't be reached and where the charge is low", () => {
    const route = made("Guthrie, OK");
    expect(unreachableLine(route, adj, undefined, (w) => stopName(route, w))).toBe("In this cold you wouldn't reach Guthrie. Leave with more charge or add a stop.");
    expect(lowPointPlace({ Routes: [route] } as unknown as TripPlan, 1)).toBe("Guthrie");
  });
  it("keeps the old words for a dropped pin", () => {
    const route = made("A place you chose");
    expect(unreachableLine(route, adj, undefined, (w) => stopName(route, w))).toContain("reach the next stop.");
    expect(lowPointPlace({ Routes: [route] } as unknown as TripPlan, 1)).toBe("your stop");
  });
});
