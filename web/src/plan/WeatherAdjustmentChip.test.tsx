import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { setDistanceUnit, setTemperatureUnit } from "../lib/preferences";
import { WeatherAdjustmentChip } from "./WeatherAdjustmentChip";
import type { TripPlan } from "../lib/api";

// A cold, windy leg that pushes the arrival below the target. The server's numbers are metric: 5 degrees C, 40 km/h.
const plan = (leg: object) =>
  ({
    Routes: [{ ArrivalSoC: 30, Waypoints: [{}, { ArrivalSoC: 30 }] }],
    weather_adjustment: { adjusted_arrival_soc: [18], final_arrival_soc: 18, below_target: true, target_arrival_soc: 20, legs: [{ multiplier: 1.2, ...leg }] },
  }) as unknown as TripPlan;

const prefs = (distanceUnit: "mi" | "km", temperatureUnit: "c" | "f") => {
  setDistanceUnit(distanceUnit);
  setTemperatureUnit(temperatureUnit);
};

afterEach(cleanup);

describe("WeatherAdjustmentChip units", () => {
  it("says temperature and headwind in the account's imperial units", () => {
    prefs("mi", "f");
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 5, headwind_kph: 40 })} />);
    expect(screen.getByText(/cold \(41°F\) \+ 25 mph headwind/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/°C|kph|km\/h/);
  });
  it("says them in metric when the account is metric", () => {
    prefs("km", "c");
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 5, headwind_kph: 40 })} />);
    expect(screen.getByText(/cold \(5°C\) \+ 40 km\/h headwind/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/°F|mph|kph/);
  });
  it("keeps the thresholds in metric: 32 C is heat and reads 90°F", () => {
    prefs("mi", "f");
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 32 })} />);
    expect(screen.getByText(/heat \(90°F\)/)).toBeTruthy();
  });
  it("pins the edges: 9 C is cold and 10 C is not; 10 km/h is silent and 11 is named", () => {
    prefs("km", "c");
    const { unmount } = render(<WeatherAdjustmentChip plan={plan({ temp_c: 9, headwind_kph: 11 })} />);
    expect(screen.getByText(/cold \(9°C\) \+ 11 km\/h headwind/)).toBeTruthy();
    unmount();
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 10, headwind_kph: 10, precip_mm: 1 })} />);
    expect(document.body.textContent).not.toMatch(/cold|headwind/);
  });
  it("names no cold or wind that the planner's own figures already hold", () => {
    prefs("mi", "f");
    const p = plan({ temp_c: 5, headwind_kph: 40, precip_mm: 1 });
    p.weather_adjustment!.planner_weather = true;
    const { unmount } = render(<WeatherAdjustmentChip plan={p} />);
    expect(screen.getByText(/This counts rain\./)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/cold|headwind/);
    unmount();
    p.weather_adjustment!.legs[0].snow = true;
    render(<WeatherAdjustmentChip plan={p} />);
    expect(screen.getByText(/This counts snow\./)).toBeTruthy();
  });
  it("says feels like when the air temperature on the stop row differs", () => {
    prefs("mi", "f");
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 1, air_temp_c: 5 })} />);
    expect(screen.getByText(/cold \(feels like 34°F\)/)).toBeTruthy();
  });
  it("does not say feels like when both round to the same temperature", () => {
    prefs("km", "c");
    render(<WeatherAdjustmentChip plan={plan({ temp_c: 4.6, air_temp_c: 5.2 })} />);
    expect(screen.getByText(/cold \(5°C\)/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/feels like/);
  });
});

// Made-up places. The planner's own figures: 11 percent at the stop, 8 at the end.
const trip = (atStop: number, atEnd: number, target = 5) =>
  ({
    Routes: [{ ArrivalSoC: atEnd, Waypoints: [{}, { Name: "Elm Road", ArrivalSoC: atStop, PlannedArrivalSoC: 11 }, { ArrivalSoC: atEnd, PlannedArrivalSoC: 8 }] }],
    weather_adjustment: { adjusted_arrival_soc: [atStop, atEnd], final_arrival_soc: atEnd, target_arrival_soc: target, legs: [{ multiplier: 1.3, temp_c: -10 }, { multiplier: 1.1, temp_c: 2 }] },
  }) as unknown as TripPlan;

describe("WeatherAdjustmentChip lowest point", () => {
  const said = (p: TripPlan) => {
    prefs("mi", "f");
    render(<WeatherAdjustmentChip plan={p} destLabel="Oakton, Somewhere" />);
    return document.body.textContent ?? "";
  };

  it("names a stop the truck barely reaches, once", () => {
    const text = said(trip(2, 3));
    expect(text).toContain("You'd reach Elm Road with only 2%");
    expect(text).toContain("cold (14°F)");
    expect(text).toContain("stop earlier");
    expect(document.querySelectorAll("[data-low-point]")).toHaveLength(1);
  });
  it("names the destination when that is the lowest", () => {
    expect(said(trip(4, 2))).toContain("You'd reach Oakton with only 2%");
  });
  it("gives the reason of the stretch since the last charge only", () => {
    const p = trip(30, 2);
    p.Routes[0].Waypoints[1].DepartureSoC = 60;
    const text = said(p);
    expect(text).toContain("cold (36°F)");
    expect(text).not.toContain("14°F");
  });
  it("does not take a stop driven through for a charge", () => {
    const p = trip(30, 2);
    // The server's departure ends a hair above the arrival where nothing was charged.
    p.Routes[0].Waypoints[1].DepartureSoC = 30.000000000000004;
    expect(said(p)).toContain("cold (14°F)");
  });
  it("warns about a stop going from 11 to 2 percent, whatever the target", () => {
    expect(said(trip(2, 30, 20))).toContain("You'd reach Elm Road with only 2%");
  });
  it("is silent about a stop going from 10 to 8 percent in mild weather", () => {
    const p = trip(8, 30, 20);
    p.Routes[0].Waypoints[1].PlannedArrivalSoC = 10;
    expect(said(p)).toBe("");
  });
  it("is silent about a destination the planner itself already had under the target", () => {
    const p = trip(30, 12, 20);
    p.Routes[0].Waypoints[2].PlannedArrivalSoC = 15;
    expect(said(p)).toBe("");
  });
  it("compares the whole percents shown", () => {
    expect(said(trip(4.6, 30))).toBe("");
    cleanup();
    const p = trip(30, 19.6, 20);
    p.Routes[0].Waypoints[2].PlannedArrivalSoC = 25;
    expect(said(p)).toBe("");
  });
  it("on a trip saved before the stops were corrected, speaks only of the destination", () => {
    const p = trip(12, 8);
    for (const w of p.Routes[0].Waypoints) delete w.PlannedArrivalSoC;
    p.Routes[0].ArrivalSoC = 8;
    p.weather_adjustment!.adjusted_arrival_soc = [1, 2];
    p.weather_adjustment!.final_arrival_soc = 2;
    const text = said(p);
    expect(text).toContain("You'd reach Oakton with only 2%");
    expect(text).not.toContain("Elm Road");
  });
  it("is silent at or above the target, and where the correction moves nothing", () => {
    expect(said(trip(6, 7))).toBe("");
    cleanup();
    expect(said(trip(11, 8))).toBe("");
  });
});
