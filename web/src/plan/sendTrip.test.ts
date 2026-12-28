import { describe, expect, it } from "vitest";
import { ApiError, type TripRoute } from "../lib/api";
import { newSendID, outcomeOfError, outcomeWords, sendTripBody, tripStops, tripToSend } from "./sendTrip";

const wp = (Name: string, Latitude: number, Longitude: number, Source?: string, more: object = {}) => ({ Name, Latitude, Longitude, Source, WaypointType: "waypoint", ...more });
const route = (...w: object[]) => ({ Waypoints: w }) as unknown as Pick<TripRoute, "Waypoints">;
const places = [
  { lat: 1, lon: 1, label: "Home, 1 Main St" },
  { lat: 2, lon: 2, label: "Diner" },
  { lat: 3, lon: 3, label: "Lake, Shore Rd" },
];

describe("tripStops", () => {
  it("keeps every stop in driving order, and a charger with its id", () => {
    const r = route(wp("", 1, 1, "origin"), wp("Fast Charge, Town", 1.5, 1.5, "planner", { WaypointType: "charger", EntityID: "c-1" }), wp("Diner", 2.0001, 2, "via"), wp("Hotel", 2.5, 2.5, "overnight"), wp("", 3, 3, "destination"));
    expect(tripStops(r, places, "a", "b")).toEqual([
      { name: "Home", address: "Home, 1 Main St", lat: 1, lon: 1 },
      { name: "Fast Charge, Town", place_id: "c-1", planned: true, lat: 1.5, lon: 1.5 },
      { name: "Diner", lat: 2, lon: 2 },
      { name: "Hotel", lat: 2.5, lon: 2.5 },
      { name: "Lake", address: "Lake, Shore Rd", lat: 3, lon: 3 },
    ]);
  });
  it("works on a plan saved without sources", () => {
    const r = route(wp("", 1, 1), wp("Fast charger", 1.5, 1.5, undefined, { WaypointType: "charger" }), wp("x", 2, 2), wp("", 3, 3));
    expect(tripStops(r, places, "a", "b").map((s) => s.name)).toEqual(["Home", "Fast charger", "Diner", "Lake"]);
  });
  it("keeps a charger the person added when Rivolt's are left out", () => {
    const c = { WaypointType: "charger", EntityID: "c" };
    const r = route(wp("", 1, 1, "origin"), wp("Picked", 1.5, 1.5, "planner", c), wp("Diner", 2, 2, "via", c), wp("", 3, 3, "destination"));
    const trip = tripToSend(tripStops(r, places, "a", "b"), { places, target: "", avoidAdapter: false })!;
    expect(sendTripBody(trip, true, "id").stops).toHaveLength(4);
    expect(sendTripBody(trip, false, "id")).toMatchObject({ send_id: "id", stops: [{ name: "Home" }, { name: "Diner", place_id: "c" }, { name: "Lake" }] });
    expect(JSON.stringify(sendTripBody(trip, true, "id"))).not.toContain("planned");
  });
  it("names the ends of a day by the day's labels", () => {
    expect(tripStops(route(wp("", 8, 8), wp("", 9, 9)), places, "Truck", "Inn, 5 Hill Rd").map((s) => s.name)).toEqual(["Truck", "Inn"]);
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
