import { describe, expect, it } from "vitest";
import type { TripRoute, TripWeatherAdjustment } from "../lib/api";
import { geocodePlace, placeOfLabel } from "./routeBar";
import { placeOnly, unreachableLine } from "./unreachable";

const route = { Waypoints: [{ Name: "Start" }, { Name: "Sample Fast Charge, Barstow" }, { Name: "" }] } as unknown as TripRoute;
const adj = (waypoint: number, cause: string) => ({ unreachable: { waypoint, cause } }) as unknown as TripWeatherAdjustment;

const line = (r: TripRoute | undefined, a: TripWeatherAdjustment | undefined, dest?: string) => unreachableLine(r, a, dest, (w) => w.Name);

describe("why a corrected plan does not get there", () => {
  it("names the next charger and the weather", () => {
    expect(line(route, adj(1, "cold"))).toBe("In this cold you wouldn't reach Sample Fast Charge. Leave with more charge or add a stop.");
  });
  it("names the destination, and the truck's setup", () => {
    expect(line(route, adj(2, "setup"), "Las Vegas, NV")).toBe("With your truck's setup you wouldn't reach Las Vegas. Leave with more charge or add a stop.");
    expect(line(route, adj(2, "headwind"))).toBe("Into this headwind you wouldn't reach your destination. Leave with more charge or add a stop.");
  });
  it("says what helps: a figure, or only a stop", () => {
    const u = (more: object) => ({ unreachable: { waypoint: 2, cause: "cold", ...more } }) as unknown as TripWeatherAdjustment;
    expect(line(route, u({ leave_with: 88 }))).toBe("In this cold you wouldn't reach your destination. Leave with 88%.");
    expect(line(route, u({ add_stop: true }))).toBe("In this cold you wouldn't reach your destination. Add a stop.");
  });
  it("does not cut a name inside its brackets", () => {
    const store = { Waypoints: [{ Name: "Start" }, { Name: "Sample Store (Pine Hollow, CO) [Example Charging]" }, { Name: "" }] } as unknown as TripRoute;
    expect(line(store, adj(1, "cold"))).toBe("In this cold you wouldn't reach Sample Store. Leave with more charge or add a stop.");
    expect(placeOnly("[Example Charging]")).toBe("[Example Charging]"); // never nothing where there is a name
    expect(placeOnly("Sample (old) Store")).toBe("Sample Store");
    expect(placeOnly(undefined)).toBe("");
    // The planner's bar and the map's label go by the same rule, and still skip a street.
    expect(placeOfLabel("Sample Store (Pine Hollow, CO) [Example Charging]")).toBe("Sample Store");
    expect(placeOfLabel("12 Main St, Pine Hollow (north, by the mill), CO")).toBe("Pine Hollow");
    expect(placeOfLabel("(Pine Hollow, CO)")).toBe("(Pine Hollow");
    expect(geocodePlace({ name: "Sample Store (Pine Hollow, CO)" })).toBe("Sample Store");
    // A long run of openers or spaces stays quick.
    const t = performance.now();
    placeOnly("(".repeat(50_000));
    placeOnly(`x${" ".repeat(50_000)}y`);
    expect(performance.now() - t).toBeLessThan(1000);
  });
  it("says nothing when the plan reaches it", () => {
    expect(line(route, {} as TripWeatherAdjustment)).toBeNull();
    expect(line(route, undefined)).toBeNull();
  });
});
