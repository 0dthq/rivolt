import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { stubFetchRoutes } from "../test/fetchRoutes";

// A single drive from a spot back to it, with no park (a school run): the page hands the map the two ways. Made-up places near (10, 10).
type P = { lat: number; lon: number; t: number; leg?: number };
const seen: { points: P[]; ways?: string[]; stops?: { label: string }[] }[] = [];
vi.mock("../map/DriveMap", () => ({
  DriveMap: (p: { points: P[]; ways?: string[]; stops?: { label: string }[] }) => {
    seen.push(p);
    return null;
  },
}));
// The timeline's zoom: a button that sets a stretch with no sample in it, as zooming into a long dropout does.
const zoom = { window: [0, 0] as [number, number] };
vi.mock("../components/DriveTimeline", () => ({
  DriveTimeline: (p: { onViewWindowChange: (w: [number, number]) => void }) => <button onClick={() => p.onViewWindowChange(zoom.window)}>zoom</button>,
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
async function mapProps(rows: ReturnType<typeof samples>, RoutePolyline?: string) {
  const last = rows[rows.length - 1];
  const drive = {
    ID: "d1", VehicleID: "truck-A", StartedAt: iso(0), EndedAt: last.At, DistanceMi: 3, StartSoCPct: 70, EndSoCPct: 60,
    StartOdometerMi: 100, EndOdometerMi: 103, StartLat: rows[0].Lat, StartLon: rows[0].Lon, EndLat: last.Lat, EndLon: last.Lon,
    MaxSpeedMph: 40, AvgSpeedMph: 30, EnergyUsedKWh: 2, Source: "live", RoutePolyline,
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

  it("the stored route, shown when the zoom holds no sample, is split at its own turn", async () => {
    zoom.window = [T0 + 1000, T0 + 2000];
    // Stored: 2 km east and back, a point every 500 m, unlike the samples.
    const lons = [0, 500, 1000, 1500, 2000, 1500, 1000, 500, 0].map((e) => 10 + e / 109_500);
    let la = 0, lo = 0;
    const enc = (d: number) => { let v = d < 0 ? ~(d << 1) : d << 1, s = ""; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
    const polyline = lons.map((lon) => { const a = 1_000_000, o = Math.round(lon * 1e5), s = enc(a - la) + enc(o - lo); [la, lo] = [a, o]; return s; }).join("");
    // The samples have a dropout in the stretch zoomed into.
    const rows = samples([0, 2000], [0, 0]).filter((r) => { const t = Date.parse(r.At) - T0; return t < 100_000 || t > 300_000; });
    await mapProps(rows, polyline);
    seen.length = 0;
    fireEvent.click(screen.getByText("zoom"));
    await waitFor(() => expect(seen.some((p) => p.points.length === 10)).toBe(true));
    const p = seen.at(-1)!;
    expect(p.ways).toEqual(["out", "back"]);
    expect(p.points.map((x) => x.leg)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
  });

  it("the first fix came late: the pin left at home still makes it a drive back to its start", async () => {
    const rows = samples([0, 2000], [0, 0]).filter((r) => r.Lon > 10 + 400 / 109_500 || Date.parse(r.At) - T0 > 100_000);
    const home = { ...rows[0], At: iso(-60), ShiftState: "P", Lon: 10, LocationFixAt: iso(-60) };
    const p = await mapProps([home, ...rows]);
    expect(p.ways).toEqual(["out", "back"]);
  });

  it("a drive that ends elsewhere draws as before", async () => {
    const p = await mapProps(samples([0, 3000]));
    expect(p.ways).toBeUndefined();
  });
});

// Two school runs merged into one round trip: two legs, each from the spot back to it, 900 s apart. 2 km east and back, on one road.
const enc = (d: number) => { let v = d < 0 ? ~(d << 1) : d << 1, s = ""; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
const stored = () => {
  let la = 0, lo = 0;
  return [0, 500, 1000, 1500, 2000, 1500, 1000, 500, 0].map((e) => { const a = 1_000_000, o = Math.round((10 + e / 109_500) * 1e5), s = enc(a - la) + enc(o - lo); [la, lo] = [a, o]; return s; }).join("");
};
async function outings(withSamples: boolean, lateBy = 0) {
  const one = samples([0, 2000], [0, 0]);
  const two = one.map((r) => { const t = (Date.parse(r.At) - T0) / 1000 + 900; return { ...r, At: iso(t), LocationFixAt: iso(t) }; });
  const [a, b] = ([["d1", one], ["d2", two]] as const).map(([ID, rows]) => ({
    ID, VehicleID: "truck-A", StartedAt: rows[0].At, EndedAt: rows.at(-1)!.At, DistanceMi: 2.5, StartSoCPct: 70, EndSoCPct: 60, StartOdometerMi: 100, EndOdometerMi: 102.5,
    StartLat: 10, StartLon: 10, EndLat: 10, EndLon: 10, MaxSpeedMph: 40, AvgSpeedMph: 30, EnergyUsedKWh: 2, Source: "live", RoutePolyline: stored(),
  }));
  stubFetchRoutes({ "/api/drives/d1": { body: a }, "/api/drives/d2": { body: b }, "/api/drives": { body: [b, a] }, "/api/samples": { body: withSamples ? [...one.slice(lateBy), ...two] : [] }, "/api/vehicles": { body: [] } });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/drives/d1"]}>
        <Routes>
          <Route path="/drives/:id" element={<DriveDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(seen.some((p) => p.points.length > 10 && (p.ways?.length ?? 0) >= 2)).toBe(true));
}

describe("DriveDetailPage, two outings from home merged into one round trip", () => {
  beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }));
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); seen.length = 0; });

  it("each outing has its way there and back", async () => {
    await outings(true);
    expect(seen.at(-1)!.ways).toEqual(["out", "back", "out", "back"]);
  });

  it("an outing whose first fix came late is still split, by the pin left at home", async () => {
    await outings(true, 6);
    expect(seen.at(-1)!.ways).toEqual(["out", "back", "out", "back"]);
  });

  it("a zoom that starts after the first outing turned keeps that stretch a way back", async () => {
    await outings(true);
    seen.length = 0;
    zoom.window = [T0 + 260_000, T0 + 2_000_000];
    fireEvent.click(screen.getByText("zoom"));
    await waitFor(() => expect(seen.some((p) => p.points.length > 0 && p.points.length < 70)).toBe(true));
    expect(seen.at(-1)!.ways).toEqual(["back", "out", "back"]);
  });

  it("the stored routes, shown with no sample, are split at their own turns", async () => {
    await outings(false);
    expect(seen.at(-1)!.ways).toEqual(["out", "back", "out", "back"]);
  });
});
