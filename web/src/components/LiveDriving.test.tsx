import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveDrivingView } from "./LiveDriving";
import { LivePanel } from "./LivePanel";
import * as prefs from "../lib/preferences";
import { backend, type Vehicle, type VehicleState } from "../lib/api";

vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), useDesignPreview: (k: string) => k === "live_v2" }));
vi.mock("./charts", async (orig) => ({
  ...(await orig<typeof import("./charts")>()),
  LineChart: (p: { series: { points: { x: number }[] }[] }) => <div data-testid="climb-end">{new Date(p.series[0].points.at(-1)!.x).toISOString()}</div>,
}));
vi.mock("../map/LiveDriveMap", () => ({ LiveDriveMap: (p: { wholeDrive?: boolean }) => <div data-testid="map" data-whole={String(p.wholeDrive)} /> }));

const truck = { id: "v1", name: "Truck", model: "R2", image_url: "" } as Vehicle;
const state = (over: Partial<VehicleState> = {}) =>
  ({ at: new Date().toISOString(), vehicle_id: "v1", gear: "D", latitude: 40, longitude: -100, battery_level_pct: 60, distance_to_empty: 300, pack_temp_avg_c: 0, charger_state: "", charger_status: "", charger_power_kw: 0, speed_kph: 80, ...over }) as VehicleState;
const drive = { started_at: "2026-11-13T11:00:00Z", distance_mi: 40, soc_used_pct: 16, energy_used_kwh: 14, elapsed_sec: 3600 };

function show(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/live"]}>
        <Routes>
          <Route path="/" element={<div>Now page</div>} />
          <Route path="/live" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, client };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.restoreAllMocks();
  // The bar chart measures itself; jsdom has no ResizeObserver.
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(backend, "liveDrive").mockResolvedValue(drive as never);
  vi.spyOn(backend, "samples").mockResolvedValue([]);
  vi.spyOn(backend, "liveDestination").mockResolvedValue(null);
});

describe("LiveDrivingView", () => {
  it("leaves altitude to the elevation graph, and draws no tire it has no pressure for", async () => {
    vi.spyOn(prefs, "usePreferences").mockReturnValue({ distanceUnit: "km", temperatureUnit: "c" } as never);
    show(<LiveDrivingView vehicle={truck} state={state({ altitude_m: 240, tire_pressure_status_fl: "warning_puncture" } as Partial<VehicleState>)} />);
    await screen.findByTestId("live-gauges");
    expect(screen.queryByTestId("gauge-altitude")).toBeNull();
    expect(screen.queryByTestId("live-tires")).toBeNull();
  });
  it("shows the arrival and the next stop of a trip, with the whole drive in frame", async () => {
    vi.spyOn(backend, "liveDestination").mockResolvedValue({ name: "End", lat: 41, lon: -100, eta: "2026-11-13T13:00:00Z", miles_left: 20, next_stop: { name: "Charger", miles: 8.2 }, arrival: { low_pct: 53, high_pct: 53 } });
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect((await screen.findByTestId("live-arrival")).textContent).toBe("About 53% on arrival, estimate");
    expect(screen.getByTestId("live-next-stop").textContent).toBe("Next stop: Charger, 8.2 mi");
    expect((await screen.findByTestId("map")).dataset.whole).toBe("true");
  });
  it("says nothing about a destination it does not have", async () => {
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect(await screen.findByTestId("map")).toBeTruthy();
    expect(screen.queryByTestId("live-arrival")).toBeNull();
    expect(screen.queryByTestId("live-next-stop")).toBeNull();
  });
  it("says a far arrival as a range, and the server's cost and pieces", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, estimated_cost: 3.5, estimated_currency: "USD", efficiency: { mi: { size: 5, values: [2.5, null, 1.7] } } } as never);
    vi.spyOn(backend, "liveDestination").mockResolvedValue({ name: "End", lat: 41, lon: -100, eta: "2026-11-13T13:00:00Z", miles_left: 90, arrival: { low_pct: 12, high_pct: 28 } });
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect((await screen.findByTestId("live-arrival")).textContent).toBe("About 12 to 28% on arrival, estimate");
    expect(await screen.findByText("$3.50")).toBeTruthy();
    expect(screen.getByText("Efficiency every 5 miles, mi/kWh")).toBeTruthy();
  });
  it("lists the cost so far with the names and totals when there is no usual trip to ring it against", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, estimated_cost: 3.5, estimated_currency: "USD" } as never);
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect((await screen.findByTestId("live-truck-card")).textContent).toContain("Cost so far$3.50estimate, home rate");
    expect(screen.queryByTestId("gauge-cost")).toBeNull();
  });
  it("draws a small gauge left alone on its row at the large size", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, avg_speed_mph: 40 } as never);
    show(<LiveDrivingView vehicle={truck} state={state({ pack_temp_avg_c: 0, pack_temp_min_c: 0, pack_temp_max_c: 0 } as Partial<VehicleState>)} />);
    expect((await screen.findByTestId("gauge-average")).className).toContain("sm:basis-56");
  });
  it("says every mile, not every 1 miles", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, efficiency: { mi: { size: 1, values: [2.5, 2.1] } } } as never);
    show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect(await screen.findByText("Efficiency every mile, mi/kWh")).toBeTruthy();
  });
  it("shows the drive's average speed as a gauge in the driver's unit, and not at 0", async () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, avg_speed_mph: 40 } as never);
    const first = show(<LiveDrivingView vehicle={truck} state={state({ trailer_state: "present" })} />);
    expect((await screen.findByTestId("gauge-average")).textContent).toBe("40mphAverage speed0 to 100");
    first.unmount();
    vi.spyOn(prefs, "usePreferences").mockReturnValue({ distanceUnit: "km", temperatureUnit: "c" } as never);
    const second = show(<LiveDrivingView vehicle={truck} state={state()} />);
    expect((await screen.findByTestId("gauge-average")).textContent).toBe("64km/hAverage speed0 to 160");
    second.unmount();
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, avg_speed_mph: 0 } as never);
    show(<LiveDrivingView vehicle={truck} state={state({ trailer_state: "present" })} />);
    expect(await screen.findByText("Trailer")).toBeTruthy();
    expect(screen.queryByText("Average speed")).toBeNull();
  });
  it("says it is waiting when a drive has nothing to show yet", () => {
    vi.spyOn(backend, "liveDrive").mockResolvedValue(null);
    show(<LiveDrivingView vehicle={truck} state={state({ latitude: 0, longitude: 0 })} />);
    expect(screen.getByTestId("live-waiting")).toBeTruthy();
  });
});

describe("LivePanel with live_v2", () => {
  it("stays for a parked truck and shows its details", async () => {
    vi.spyOn(backend, "vehicles").mockResolvedValue([truck]);
    vi.spyOn(backend, "vehicleState").mockResolvedValue(state({ gear: "P", speed_kph: 0, charger_state: "", charger_status: "", charger_power_kw: 0, odometer_km: 16_093.44, charging_disabled_all: "", charger_derate_status: "" }));
    vi.spyOn(backend, "drives").mockResolvedValue([]);
    vi.spyOn(backend, "charges").mockResolvedValue([]);
    show(<LivePanel />);
    expect((await screen.findByTestId("live-truck-card")).textContent).toContain("Odometer10,000 mi");
    expect(screen.queryByText("Now page")).toBeNull();
  });
  it("says so when a later read fails, over the last values", async () => {
    vi.spyOn(backend, "vehicles").mockResolvedValue([truck]);
    const read = vi.spyOn(backend, "vehicleState").mockResolvedValue(state({ gear: "P", speed_kph: 0, odometer_km: 16_093.44, charging_disabled_all: "" }));
    vi.spyOn(backend, "drives").mockResolvedValue([]);
    vi.spyOn(backend, "charges").mockResolvedValue([]);
    const { client } = show(<LivePanel />);
    await screen.findByTestId("live-truck-card");
    read.mockRejectedValue(new Error("boom"));
    await client.refetchQueries({ queryKey: ["rivian", "state"] });
    expect((await screen.findByRole("alert", undefined, { timeout: 3000 })).textContent).toContain("boom");
    expect(screen.getByTestId("live-truck-card")).toBeTruthy();
  });
  it("says a truck with no new position for a while was last seen driving, and when", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 10, 20, 12, 0) });
    const fix = new Date(Date.now() - 3 * 3600_000);
    vi.spyOn(backend, "vehicles").mockResolvedValue([truck]);
    vi.spyOn(backend, "vehicleState").mockResolvedValue(state({ at: new Date().toISOString(), location_fix_at: fix.toISOString() }));
    show(<LivePanel />);
    const when = fix.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    expect((await screen.findByTestId("live-last-seen")).textContent).toContain(when);
    expect(screen.queryByText("driving")).toBeNull();
    expect(screen.getByText("offline")).toBeTruthy();
    expect(screen.getByTestId("live-footer").textContent).toContain(`Updated ${when}`);
  });
  it("draws a lost truck's drive up to when it was last seen, and promises nothing ahead", async () => {
    const fix = Date.now() - 20 * 60_000;
    vi.spyOn(backend, "vehicles").mockResolvedValue([truck]);
    vi.spyOn(backend, "vehicleState").mockResolvedValue(state({ location_fix_at: new Date(fix).toISOString() }));
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ ...drive, started_at: new Date(fix - 600_000).toISOString() } as never);
    // The last three are re-sent snapshots, stored under new times.
    vi.spyOn(backend, "samples").mockResolvedValue([-60, 0, 180, 360, 540].map((s) => ({ At: new Date(fix + s * 1000).toISOString(), Lat: 40, Lon: -100, altitude_m: 100 })) as never);
    vi.spyOn(backend, "liveDestination").mockResolvedValue({ name: "End", lat: 41, lon: -100, eta: "2026-11-13T13:00:00Z", miles_left: 20, next_stop: { name: "Charger", miles: 8.2 }, arrival: { low_pct: 53, high_pct: 53 } });
    show(<LivePanel />);
    expect((await screen.findByTestId("climb-end")).textContent).toBe(new Date(fix).toISOString());
    await screen.findByTestId("map");
    expect(screen.queryByTestId("live-arrival")).toBeNull();
    expect(screen.queryByTestId("live-next-stop")).toBeNull();
  });
  it("stays while a truck is driving", async () => {
    vi.spyOn(backend, "vehicles").mockResolvedValue([truck]);
    vi.spyOn(backend, "vehicleState").mockResolvedValue(state());
    show(<LivePanel />);
    expect(await screen.findByText("driving")).toBeTruthy();
    expect(screen.queryByText("Now page")).toBeNull();
  });
});
