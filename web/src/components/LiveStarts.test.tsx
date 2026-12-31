// The first minute of a drive and of a charge, and a truck or account with nothing to compare against: no full ring, no NaN, no empty tile.
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, type Charge, type LiveSession, type Vehicle, type VehicleState } from "../lib/api";
import * as prefs from "../lib/preferences";
import { LiveChargeDig } from "./LiveDig";
import { LiveDrivingView } from "./LiveDriving";

vi.mock("../map/LiveDriveMap", () => ({ LiveDriveMap: () => <div data-testid="map" /> }));

const truck = { id: "v", model: "R2", image_url: "" } as Vehicle;
const state = (over: Partial<VehicleState> = {}) =>
  ({ at: new Date().toISOString(), vehicle_id: "v", gear: "D", latitude: 40, longitude: -100, pack_temp_avg_c: 0, charger_state: "", charger_status: "", charger_power_kw: 0, speed_kph: 80, ...over }) as VehicleState;

function show(ui: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}
const tile = async (id: string) => (await screen.findByTestId(`gauge-${id}`)).textContent;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(backend, "liveDrive").mockResolvedValue(null);
  vi.spyOn(backend, "liveDestination").mockResolvedValue(null);
  vi.spyOn(backend, "samples").mockResolvedValue([]);
  vi.spyOn(backend, "drives").mockResolvedValue([]);
  vi.spyOn(backend, "allCharges").mockResolvedValue([]);
});
afterEach(cleanup);

describe("the first minute of a drive", () => {
  it("shows the speed against a fixed end and nothing that needs a history", async () => {
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect(await tile("speed")).toBe("50mphSpeed0 to 100 mph");
    for (const id of ["efficiency", "average", "cost", "battery-temp", "compass"]) expect(screen.queryByTestId(`gauge-${id}`)).toBeNull();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("says nothing of the air outside, which the Now card has from the weather service", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ started_at: new Date(Date.now() - 600_000).toISOString(), distance_mi: 4 } as never);
    const at = (s: number) => ({ At: new Date(Date.now() - s * 1000).toISOString(), VehicleID: "v", OutsideTempC: 12, altitude_m: s, Lat: 40, Lon: -100 });
    vi.spyOn(backend, "samples").mockResolvedValue([at(300), at(60)] as never);
    show(<LiveDrivingView vehicle={truck} state={state({ odometer_km: 100 } as Partial<VehicleState>)} />);
    expect(await screen.findByText("Elevation")).toBeTruthy(); // the samples have arrived
    expect(document.body.textContent).toContain("Odometer");
    expect(document.body.textContent).not.toContain("Outside");
  });

  it("keeps the same fixed ends in metric", async () => {
    vi.spyOn(prefs, "usePreferences").mockReturnValue({ distanceUnit: "km", temperatureUnit: "c" } as never);
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ started_at: "2026-11-13T11:00:00Z", max_speed_mph: 50, efficiency: { km: { size: 1, values: [4.1] } } } as never);
    show(<LiveDrivingView vehicle={truck} state={state({ pack_temp_avg_c: 20, heading_deg: 270, altitude_m: 610 } as Partial<VehicleState>)} />);
    expect(await tile("efficiency")).toContain("0 to 8 km/kWh");
    expect(await tile("speed")).toBe("80km/hSpeed0 to 160 km/hmark: this drive\'s top 80");
    expect(await tile("battery-temp")).toContain("-20 to 60°C");
    expect(await tile("compass")).toBe("NWHeading270° · 610 m"); // the dial's own N, then the reading
  });
});

describe("the first minute of a charge with no charge here before", () => {
  const charging = (kwNow: number) => state({ gear: "P", charger_state: "charging_active", charger_power_kw: kwNow } as Partial<VehicleState>);
  const open = (max: number) => ({ ID: "open", VehicleID: "v", StartedAt: new Date(Date.now() - 60_000).toISOString(), EndedAt: new Date().toISOString(), MaxPowerKW: max, FinalState: "charging_active", Cost: 0, EnergyAddedKWh: 0 }) as Charge;
  const session = { active: true, is_free_session: false, current_price: "0.5", total_charged_energy_kwh: 1, power_kw: 0 } as unknown as LiveSession;

  it("ends the ring at a fast charger's power on DC, with no average yet", async () => {
    vi.spyOn(backend, "allCharges").mockResolvedValue([open(150)]);
    show(<LiveChargeDig vehicle={truck} state={charging(150)} session={session} />);
    expect(await tile("power")).toBe("150kWCharging powerof 220 kW, a fast charger");
    expect(screen.queryByTestId("gauge-average")).toBeNull();
    expect(screen.queryByTestId("live-curves")).toBeNull();
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("shows neither an average nor a price on a home charger", async () => {
    vi.spyOn(backend, "allCharges").mockResolvedValue([open(11)]);
    const at = (s: number) => ({ At: new Date(Date.now() - s * 1000).toISOString(), VehicleID: "v", ChargerPowerKW: 11, BatteryLevelPct: 40 });
    vi.spyOn(backend, "samples").mockResolvedValue([at(40), at(20)] as never);
    show(<LiveChargeDig vehicle={truck} state={charging(10.8)} session={session} />);
    expect(await tile("power")).toBe("10.8kWCharging powerof 11.5 kW, a home charger");
    for (const id of ["average", "price"]) expect(screen.queryByTestId(`gauge-${id}`)).toBeNull();
  });
});
