import { describe, expect, it } from "vitest";
import { chosenOwned } from "./selectedVehicle";

describe("chosenOwned", () => {
  const list = [{ rivian_vehicle_id: "a" }, { rivian_vehicle_id: "b" }];
  it("is the truck picked before, else the first", () => {
    expect(chosenOwned(list, "b")).toBe(list[1]);
    expect(chosenOwned(list, null)).toBe(list[0]);
    expect(chosenOwned(list, "gone")).toBe(list[0]);
    expect(chosenOwned([], "a")).toBeUndefined();
    expect(chosenOwned(undefined, "a")).toBeUndefined();
  });
});
