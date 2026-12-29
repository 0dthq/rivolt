import { describe, expect, it } from "vitest";
import { assumedStart, usualHomeKw } from "./startCharge";

const at = { live: 52, limit: 80, atHome: true, hoursUntil: 20, homeKw: 10, packKwh: 130 };

describe("assumedStart", () => {
  it("leaving now is the truck's charge, with nothing to explain", () => {
    expect(assumedStart({ ...at, hoursUntil: 0 })).toEqual({ soc: 52, is: "now", line: "" });
  });
  it("leaving later from home is the truck's limit when home charging gets there", () => {
    expect(assumedStart(at)).toEqual({ soc: 80, is: "limit", line: "Assumes you charge to 80% before you leave." });
  });
  it("is only as far as home charging gets by then", () => {
    expect(assumedStart({ ...at, hoursUntil: 2 })).toMatchObject({ soc: 67, is: "" });
  });
  it("stays at the charge now away from home, over the limit, or with no home power known", () => {
    for (const o of [{ atHome: false }, { limit: 40 }, { limit: null }, { homeKw: null }, { packKwh: null }]) expect(assumedStart({ ...at, ...o })).toMatchObject({ soc: 52, is: "now" });
  });
  it("is nothing with no charge known", () => {
    expect(assumedStart({ ...at, live: null })).toBeNull();
  });
});

describe("usualHomeKw", () => {
  const c = (AvgPowerKW: number, place_auto: "home" | "away" = "home", EnergyAddedKWh = 20) => ({ AvgPowerKW, place_auto, EnergyAddedKWh }) as never;
  it("is the middle of the home charges only", () => {
    expect(usualHomeKw([c(7), c(11), c(10), c(150, "away"), c(2, "home", 0.5)])).toBe(10);
    expect(usualHomeKw([c(150, "away")])).toBeNull();
  });
  it("is of the planning truck's charges, not another truck's", () => {
    const of = (VehicleID: string, AvgPowerKW: number) => ({ VehicleID, AvgPowerKW, place_auto: "home", EnergyAddedKWh: 20 }) as never;
    expect(usualHomeKw([of("mine", 7), of("other", 11), of("other", 11)], "mine")).toBe(7);
  });
});
