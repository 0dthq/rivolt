import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";

// The "Limited GPS data" note also shows when a noticeable share of the drawn route stands for no recorded position.
let share = 0;
let reports = 0;
vi.mock("../map/DriveMap", async () => {
  const { useEffect } = await import("react");
  return {
    DriveMap: ({ onFilledShare }: { onFilledShare?: (s: number) => void }) => {
      useEffect(() => {
        onFilledShare?.(share);
        reports++;
      }, [onFilledShare]);
      return null;
    },
  };
});
import DriveDetailPage from "./DriveDetailPage";
const T0 = Date.parse("2026-01-01T12:00:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
const row = (i: number) => ({
  VehicleID: "truck-A", At: iso(i * 5), Lat: 10 + i * 0.0004, Lon: 10 + i * 0.0004, SpeedMph: 40,
  ShiftState: "D", BatteryLevelPct: 60, RangeMi: 200, OdometerMi: 100, ChargingState: "", ChargerPowerKW: 0,
  ChargeLimitPct: 80, InsideTempC: 20, OutsideTempC: 20, DriveNumber: 1, ChargeNumber: 0, Source: "live",
  LocationFixAt: iso(i * 5),
});
const rows = Array.from({ length: 60 }, (_, i) => row(i));
const drive = {
  ID: "d1", VehicleID: "truck-A", StartedAt: iso(0), EndedAt: iso(59 * 5), DistanceMi: 5, StartSoCPct: 70, EndSoCPct: 60,
  StartOdometerMi: 100, EndOdometerMi: 105, StartLat: 10, StartLon: 10, EndLat: 10.02, EndLon: 10.02,
  MaxSpeedMph: 60, AvgSpeedMph: 40, EnergyUsedKWh: 3, Source: "live",
};

class RO {
  observe() {}
  unobserve() {}
  disconnect() {}
}
describe("DriveDetailPage Limited GPS note", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", RO);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it.each([
    [0.04, false],
    [0.05, true],
  ])("with %s of the route filled in shows: %s", async (filled, shown) => {
    share = filled;
    reports = 0;
    stubFetchRoutes({
      "/api/drives": { body: [drive] },
      "/api/samples": { body: rows },
      "/api/vehicles": { body: [] },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/drives/d1"]}>
          <Routes>
            <Route path="/drives/:id" element={<DriveDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByText("Route");
    // The map is a lazy part: nothing can be said about the note until it has reported its share.
    await waitFor(() => expect(reports).toBeGreaterThan(0));
    expect(screen.queryByText("Limited GPS data") !== null).toBe(shown);
  });
});
