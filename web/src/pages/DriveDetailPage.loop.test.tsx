import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";

// A single drive from a spot back to it, with no park (a school run): the page hands the map the two ways. Made-up places near (10, 10).
type P = { lat: number; lon: number; t: number; leg?: number };
const seen: { points: P[]; ways?: string[] }[] = [];
vi.mock("../map/DriveMap", () => ({
  DriveMap: (p: { points: P[]; ways?: string[] }) => {
    seen.push(p);
    return null;
  },
}));
import DriveDetailPage from "./DriveDetailPage";

const T0 = Date.parse("2026-01-01T12:00:00Z");
const iso = (s: number) => new Date(T0 + s * 1000).toISOString();
// A sample every 100 m along the given corners (metres north and east of the start).
function samples(...corners: [number, number][]) {
  const at: [number, number][] = [[0, 0]];
  for (const [n, e] of corners) {
    const [an, ae] = at[at.length - 1], k = Math.round(Math.hypot(n - an, e - ae) / 100);
    for (let i = 1; i <= k; i++) at.push([an + ((n - an) * i) / k, ae + ((e - ae) * i) / k]);
  }
  return at.map(([n, e], i) => ({
    VehicleID: "truck-A", At: iso(i * 10), Lat: 10 + n / 111_195, Lon: 10 + e / 109_500, SpeedMph: 30, ShiftState: "D", BatteryLevelPct: 60,
    RangeMi: 200, OdometerMi: 100, ChargingState: "", ChargerPowerKW: 0, ChargeLimitPct: 80, InsideTempC: 20, OutsideTempC: 20,
    DriveNumber: 1, ChargeNumber: 0, Source: "live", LocationFixAt: iso(i * 10),
  }));
}
async function mapProps(rows: ReturnType<typeof samples>) {
  const last = rows[rows.length - 1];
  const drive = {
    ID: "d1", VehicleID: "truck-A", StartedAt: iso(0), EndedAt: last.At, DistanceMi: 3, StartSoCPct: 70, EndSoCPct: 60,
    StartOdometerMi: 100, EndOdometerMi: 103, StartLat: rows[0].Lat, StartLon: rows[0].Lon, EndLat: last.Lat, EndLon: last.Lon,
    MaxSpeedMph: 40, AvgSpeedMph: 30, EnergyUsedKWh: 2, Source: "live",
  };
  stubFetchRoutes({ "/api/drives": { body: [drive] }, "/api/samples": { body: rows }, "/api/vehicles": { body: [] } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/drives/d1"]}>
        <Routes>
          <Route path="/drives/:id" element={<DriveDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(seen.some((p) => p.points.length > 0)).toBe(true));
  return seen.filter((p) => p.points.length > 0).at(-1)!;
}

describe("DriveDetailPage, a single drive back to where it began", () => {
  beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); seen.length = 0; });

  it("out and back on one road: two ways, both holding the turning point", async () => {
    const p = await mapProps(samples([0, 2000], [0, 0]));
    expect(p.ways).toEqual(["out", "back"]);
    const there = p.points.filter((x) => x.leg === 0), back = p.points.filter((x) => x.leg === 1);
    expect(there.at(-1)!.lon).toBeCloseTo(10 + 2000 / 109_500, 6);
    expect(back[0]).toEqual({ ...there.at(-1)!, leg: 1 });
    expect(back.at(-1)!.lon).toBeCloseTo(10, 6);
  });

  it("a loop with no shared road: one way", async () => {
    const p = await mapProps(samples([1000, 0], [1000, 1000], [0, 1000], [0, 0]));
    expect(p.ways).toEqual(["out"]);
    expect(p.points.every((x) => x.leg === 0)).toBe(true);
  });

  it("a drive with no fix around its turn still splits", async () => {
    const p = await mapProps(samples([0, 4000], [0, 0]).filter((r) => r.Lon < 10 + 3000 / 109_500));
    expect(p.ways).toEqual(["out", "back"]);
  });

  it("a drive that ends elsewhere draws as before", async () => {
    const p = await mapProps(samples([0, 3000]));
    expect(p.ways).toBeUndefined();
  });
});
