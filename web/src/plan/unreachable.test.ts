import { describe, expect, it } from "vitest";
import type { TripRoute, TripWeatherAdjustment } from "../lib/api";
import { unreachableLine } from "./unreachable";

const route = { Waypoints: [{ Name: "Start" }, { Name: "Sample Fast Charge, Barstow" }, { Name: "" }] } as unknown as TripRoute;
const adj = (waypoint: number, cause: string) => ({ unreachable: { waypoint, cause } }) as unknown as TripWeatherAdjustment;

describe("why a corrected plan does not get there", () => {
  it("names the next charger and the weather", () => {
    expect(unreachableLine(route, adj(1, "cold"))).toBe("In this cold you wouldn't reach Sample Fast Charge. Leave with more charge or add a stop.");
  });
  it("names the destination, and the truck's setup", () => {
    expect(unreachableLine(route, adj(2, "setup"), "Las Vegas, NV")).toBe("With your truck's setup you wouldn't reach Las Vegas. Leave with more charge or add a stop.");
    expect(unreachableLine(route, adj(2, "headwind"))).toBe("Into this headwind you wouldn't reach your destination. Leave with more charge or add a stop.");
  });
  it("says what helps: a figure, or only a stop", () => {
    const u = (more: object) => ({ unreachable: { waypoint: 2, cause: "cold", ...more } }) as unknown as TripWeatherAdjustment;
    expect(unreachableLine(route, u({ leave_with: 88 }))).toBe("In this cold you wouldn't reach your destination. Leave with 88%.");
    expect(unreachableLine(route, u({ add_stop: true }))).toBe("In this cold you wouldn't reach your destination. Add a stop.");
  });
  it("says nothing when the plan reaches it", () => {
    expect(unreachableLine(route, {} as TripWeatherAdjustment)).toBeNull();
    expect(unreachableLine(route, undefined)).toBeNull();
  });
});
