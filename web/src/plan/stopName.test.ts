import { describe, expect, it } from "vitest";
import type { TripRoute } from "../lib/api";
import { rememberPlanned, stopName } from "./sendTrip";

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
