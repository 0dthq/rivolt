import { describe, expect, it } from "vitest";
import { ApiError } from "../lib/api";
import { changedTrip, freeTripName, saveErrorText } from "./plannerHelpers";

describe("a save refused because the trip was changed elsewhere", () => {
  const trip = { id: "a", name: "Way back" };
  it("carries the stored trip, and has its own note instead of the error line", () => {
    const e = new ApiError(409, { error: "x", class: "changed", trip });
    expect(changedTrip(e)).toEqual(trip);
    expect(saveErrorText(e, "Way back")).toBeNull();
  });
  it("is not a taken name or another failure", () => {
    const taken = new ApiError(409, { error: "trip name already in use", class: "name_taken" });
    expect(changedTrip(taken)).toBeNull();
    expect(saveErrorText(taken, "Way back")).toContain("trip name already in use");
    expect(changedTrip(new Error("Failed to fetch"))).toBeNull();
  });
  it("saves as a new trip under a name that is free", () => {
    expect(freeTripName("Lake", [{ name: "Other" }])).toBe("Lake");
    expect(freeTripName("Lake", [{ name: "Lake" }, { name: "Lake (2)" }])).toBe("Lake (3)");
  });
});
