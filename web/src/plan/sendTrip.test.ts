import { describe, expect, it } from "vitest";
import { ApiError, type TripPlanMultidayDay, type TripRoute } from "../lib/api";
import { dayPlaces, newSendID, outcomeOfError, outcomeWords, plannedEnds, rememberPlanned, sendTripBody, tripStops, tripToSend, withBackupStop } from "./sendTrip";

const wp = (Name: string, Latitude: number, Longitude: number, Source?: string, more: object = {}) => ({ Name, Latitude, Longitude, Source, WaypointType: "waypoint", ...more });
const route = (...w: object[]) => ({ Waypoints: w }) as unknown as Pick<TripRoute, "Waypoints">;
const places = [
  { lat: 1, lon: 1, label: "Home, 1 Main St" },
  { lat: 2, lon: 2, label: "Diner" },
  { lat: 3, lon: 3, label: "Lake, Shore Rd" },
];

describe("plannedEnds", () => {
  it("are what the plan was made with, whatever the form holds now; the form's for a plan that has none", () => {
    const made = {} as TripRoute;
    rememberPlanned([made], { places, target: "20", avoidAdapter: false });
    const form = { origin: places[2], destination: places[0] };
    expect(plannedEnds(made, form)).toEqual({ origin: places[0], destination: places[2] });
    expect(plannedEnds({} as TripRoute, form)).toBe(form);
    expect(plannedEnds(undefined, form)).toBe(form);
  });
});

describe("withBackupStop", () => {
  it("sends a day that starts at the backup from the hotel, with the backup as a stop that is always sent", () => {
    const hotel = { lat: 41, lon: -100, label: "Example Inn" };
    const backup = { lat: 41.01, lon: -100.01, label: "Mill Road Supercharger" };
    const end = { name: "Z", lat: 43, lon: -100 };
    const stops = withBackupStop([{ name: "Example City", lat: 41.01, lon: -100.01 }, end], hotel, backup);
    expect(stops.map((s) => s.name)).toEqual(["Example Inn", "Mill Road Supercharger", "Z"]);
    const trip = tripToSend(stops, { target: "20", avoidAdapter: false } as never)!;
    expect(sendTripBody(trip, false, "id").stops).toHaveLength(3);
    expect(withBackupStop([], hotel, backup)).toEqual([]);
  });
});

describe("tripStops", () => {
  it("keeps every stop in driving order, and a charger with its id", () => {
    const r = route(wp("", 1, 1, "origin"), wp("Fast Charge, Town", 1.5, 1.5, "planner", { WaypointType: "charger", EntityID: "c-1" }), wp("Diner", 2.0001, 2, "via"), wp("Hotel", 2.5, 2.5, "overnight"), wp("", 3, 3, "destination"));
    expect(tripStops(r, places)).toEqual([
      { name: "Home", address: "Home, 1 Main St", lat: 1, lon: 1 },
      { name: "Fast Charge, Town", place_id: "c-1", planned: true, lat: 1.5, lon: 1.5 },
      { name: "Diner", lat: 2, lon: 2 },
      { name: "Hotel", lat: 2.5, lon: 2.5 },
      { name: "Lake", address: "Lake, Shore Rd", lat: 3, lon: 3 },
    ]);
  });
  it("works on a plan saved without sources", () => {
    const r = route(wp("", 1, 1), wp("Fast charger", 1.5, 1.5, undefined, { WaypointType: "charger" }), wp("x", 2, 2), wp("", 3, 3));
    expect(tripStops(r, places).map((s) => s.name)).toEqual(["Home", "Fast charger", "Diner", "Lake"]);
  });
  it("keeps a charger the person added when Rivolt's are left out", () => {
    const c = { WaypointType: "charger", EntityID: "c" };
    const r = route(wp("", 1, 1, "origin"), wp("Picked", 1.5, 1.5, "planner", c), wp("Diner", 2, 2, "via", c), wp("", 3, 3, "destination"));
    const trip = tripToSend(tripStops(r, places), { places, target: "", avoidAdapter: false })!;
    expect(sendTripBody(trip, true, "id").stops).toHaveLength(4);
    expect(sendTripBody(trip, false, "id")).toMatchObject({ send_id: "id", stops: [{ name: "Home" }, { name: "Diner", place_id: "c" }, { name: "Lake" }] });
    expect(JSON.stringify(sendTripBody(trip, true, "id"))).not.toContain("planned");
  });
  it("has nothing to send when an end of the route is not the place it was planned for", () => {
    const planned = { places, target: "", avoidAdapter: false };
    // The form was changed and saved with the older plan: "Omaha" is not where this route goes.
    expect(tripToSend(tripStops(route(wp("", 1, 1), wp("", 3, 3)), [places[0], { lat: 41, lon: -95, label: "Omaha" }]), planned)).toBeNull();
    expect(tripToSend(tripStops(route(wp("", 8, 8), wp("", 3, 3)), places), planned)).toBeNull();
    expect(tripStops(route(wp("", 1, 1), wp("", 3.005, 3)), places).map((s) => s.name)).toEqual(["Home", "Lake"]); // moved to a road
  });
  it("names a day by its own places: the night it ends at, or the truck it starts from", () => {
    const e = (latitude: number, label?: string) => ({ latitude, longitude: 1, ...(label ? { label } : {}) });
    const night = { name: "Inn, 5 Hill Rd" } as TripPlanMultidayDay["overnight"];
    const names = (d: Parameters<typeof dayPlaces>[0], ...lats: number[]) => tripStops(route(...lats.map((l) => wp("", l, 1))), dayPlaces(d)).map((s) => s.name);
    expect(names({ start: e(8, "Your truck"), vias: [e(8.5, "Diner")], end: e(9, "Town"), overnight: night }, 8, 8.5, 9)).toEqual(["Your truck", "Diner", "Inn"]);
    expect(names({ start: e(9), end: e(10, "Lake") }, 9, 10)).toEqual(["Start", "Lake"]);
    expect(names({ start: e(8), end: e(9), overnight: night }, 8, 9.5)).toEqual([]);
  });
  it("has nothing to send for a saved day without a start or an end", () => {
    const e = { latitude: 1, longitude: 1 };
    const none = null as unknown as undefined; // as JSON may hold it
    for (const d of [{ end: e }, { start: e }, { start: none, end: e }, { start: e, end: none }, {}])
      expect(tripStops(route(wp("", 1, 1), wp("", 1, 1)), dayPlaces(d))).toEqual([]);
  });
});

describe("tripToSend", () => {
  const stops = [{ name: "a", lat: 1, lon: 1 }, { name: "b", lat: 2, lon: 2 }];
  it("has the arrival target only when one was set", () => {
    expect(tripToSend(stops, { places, target: "20", avoidAdapter: true })).toEqual({ stops, arrival_percent: 20, avoid_adapter_required: true });
    expect(tripToSend(stops, { places, target: "", avoidAdapter: false })).toEqual({ stops, avoid_adapter_required: false });
  });
  it("has no trip with fewer than two places", () => {
    expect(tripToSend(stops.slice(1), { places, target: "", avoidAdapter: false })).toBeNull();
  });
});

describe("outcomes", () => {
  it("calls a lost answer unknown and a request we turned down not sent", () => {
    expect(outcomeOfError(new TypeError("Failed to fetch")).result).toBe("unknown");
    expect(outcomeOfError(new ApiError(502, "")).result).toBe("unknown");
    expect(outcomeOfError(new ApiError(400, "")).result).toBe("not_sent");
    expect(outcomeWords(outcomeOfError(new ApiError(429, ""))).text).toMatch(/^The trip was not sent\. Rivolt takes only so many/);
  });
  it("never says the trip is on the screen", () => {
    expect(outcomeWords({ result: "sent" }).text).toMatch(/^Rivian accepted the trip\./);
    expect(outcomeWords({ result: "refused", reason: "in_service" }).text).toMatch(/in service/);
    expect(outcomeWords({ result: "unknown" }).text).toMatch(/may or may not/);
    expect(outcomeWords({ result: "not_sent", reason: "paused" }).text).toMatch(/^The trip was not sent\. Rivolt has paused/);
  });
});

it("makes an id the server takes, a new one each time", () => {
  const ids = Array.from({ length: 50 }, newSendID);
  expect(new Set(ids).size).toBe(50);
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
