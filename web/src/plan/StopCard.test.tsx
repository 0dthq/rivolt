import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { StopCard } from "./StopCard";
import type { PlannedWaypoint, TripCostStop } from "../lib/api";
import type { LegWeatherFacts } from "./legWeather";

const w = { Name: "A place you chose", WaypointType: "waypoint", Source: "via", Latitude: 1, Longitude: 2, MaxPowerKW: 0, ChargeDurationSec: 0, ArrivalSoC: 0, DepartureSoC: 0, ArrivalReachableMeters: 0, DepartureReachableMeters: 0, AdapterRequired: false, EntityID: "" } as PlannedWaypoint;

describe("StopCard for your own stop", () => {
  afterEach(cleanup);
  it("is listed with the Your stop label and says the route only passes through", () => {
    render(<ol><StopCard kind="via" name={w.Name} waypoint={w} currency="USD" timeShiftMs={0} selected={false} onSelect={() => {}} showLeg={false} /></ol>);
    expect(screen.getByText("Your stop")).toBeInTheDocument();
    expect(screen.getByText("A place you chose")).toBeInTheDocument();
    expect(screen.getByText("The route passes through it")).toBeInTheDocument();
    expect(screen.queryByText(/min$/)).toBeNull();
  });
});

describe("StopCard charger badge", () => {
  afterEach(cleanup);
  it("keeps the type and power on one line", () => {
    const stop = { ...w, WaypointType: "charger", Source: "charger", Name: "Some Charger", MaxPowerKW: 200 } as PlannedWaypoint;
    const { container } = render(<ol><StopCard kind="stop" name={stop.Name} waypoint={stop} currency="USD" timeShiftMs={0} selected={false} onSelect={() => {}} showLeg={false} /></ol>);
    const badge = container.querySelector("[data-charger-type]");
    expect(badge?.textContent).toMatch(/200 kW/);
    expect(badge).toHaveClass("inline-block", "max-w-full");
  });
});

describe("StopCard times", () => {
  afterEach(cleanup);
  const time = (arrive: string, leave: string) => ({ arrive, leave, driveSec: 27_600, driveM: 600_000, change: "", date: "" });
  const stop = { ...w, WaypointType: "charger", Source: "charger", ChargeDurationSec: 1500, DistanceFromOriginMeters: 780_000 } as PlannedWaypoint;
  const prev = { ...w, DistanceFromOriginMeters: 600_000 } as PlannedWaypoint;
  const card = (p: Partial<Parameters<typeof StopCard>[0]>) =>
    render(<ol><StopCard kind="stop" name="S" waypoint={stop} prev={prev} currency="USD" timeShiftMs={0} selected={false} onSelect={() => {}} showLeg {...p} /></ol>).container;
  it("shows one time at a stop you pass through", () => {
    const text = card({ kind: "via", name: w.Name, waypoint: w, time: time("10:00 PM", "10:00 PM") }).textContent!;
    expect(text.match(/10:00 PM/g)).toHaveLength(1);
  });
  it("measures the miles over the same stretch as the drive time", () => {
    const drive = card({ time: time("1:00 PM", "1:25 PM") }).querySelector("[data-leg-drive]")!.textContent;
    expect(drive).toBe("7h 40m · 373 mi");
  });
  it("says nothing on the row where no price is known, and keeps the temperature in the line", () => {
    const stopCost = { charger_name: "S", energy_kwh: 40, cost_low: null, cost_high: null } as unknown as TripCostStop;
    const weather = { temp: "31°F" } as unknown as LegWeatherFacts;
    const c = card({ time: time("1:00 PM", "1:25 PM"), stopCost, weather });
    expect(c.textContent).not.toContain("—");
    const temp = c.querySelector("[data-leg-weather]")!;
    expect(temp.textContent).toBe("31°F");
    expect(temp.parentElement).toBe(c.querySelector("[data-stay-times]")!.parentElement!.parentElement);
    cleanup();
    expect(card({ stopCost: { ...stopCost, cost_low: 12, cost_high: 12 } }).querySelector("[data-stop-cost]")!.textContent).toBe("$12.00");
    cleanup();
    // Opened, the stop still says that its price isn't known.
    expect(card({ stopCost, selected: true }).querySelector("[data-plan-stop-detail]")!.textContent).toContain("—");
  });
  it("says or later once, after both times, behind a longer charge", () => {
    const stay = card({ time: time("1:00 PM", "1:25 PM"), later: true }).querySelector("[data-stay-times]")!.textContent!;
    expect(stay).toBe("arrive 1:00 PM → , leave 1:25 PM or later");
  });
  it("the stop with the longer charge is left later itself, and reached on time", () => {
    const stay = card({ time: time("1:00 PM", "1:25 PM"), waypoint: { ...stop, ArrivalSoC: 18, DepartureSoC: 74, PlannedDepartureSoC: 62, ChargeLonger: "rain" } as PlannedWaypoint }).querySelector("[data-stay-times]")!.textContent!;
    expect(stay).toBe("arrive 1:00 PM → , leave 1:25 PM or later");
  });
});
