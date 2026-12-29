// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { backend, type SavedTrip } from "../lib/api";
import { savePlannerDraft, type PlannerDraft } from "./plannerDraft";
import { writeLastTrip, type LastTrip } from "./plannerHelpers";
import { usePlanner } from "./usePlanner";

// Two trucks, the second one picked on Now: what is planned is planned from it and for it.
const at: Record<string, { lat: number; lon: number }> = { a: { lat: 41, lon: -100 }, b: { lat: 35, lon: -90 } };
const TRUCK = "Current vehicle position";
const last = (label: string, over: Partial<LastTrip> = {}): LastTrip => ({ origin: { ...at.a, label }, destination: { lat: 40, lon: -99, label: "X" }, extraStops: [], targetSoc: "20", driveMode: "everyday", hasAdapter: false, ...over });
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{children}</MemoryRouter>
  </QueryClientProvider>
);
const open = async () => {
  const { result } = renderHook(() => usePlanner(), { wrapper });
  await waitFor(() => expect(result.current.currentPosition?.lat).toBe(35));
  await act(() => new Promise((r) => setTimeout(r, 20)));
  return result;
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem("rivolt.selectedVehicleID", "b");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(backend, "listOwnedVehicles").mockResolvedValue({ vehicles: [{ id: "1", rivian_vehicle_id: "a", pack_kwh: 135 }, { id: "2", rivian_vehicle_id: "b", pack_kwh: 105 }] } as never);
  vi.spyOn(backend, "planStart").mockImplementation(async (id: string) => ({ position: { ...at[id], at: new Date().toISOString(), soc: 60 } }) as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the start of the last trip", () => {
  it.each([
    ["another truck's place", last(TRUCK, { vehicle: "a" }), 35],
    ["a truck's place, kept without its truck", last("Parked truck"), 35],
    ["the picked truck's own", last(TRUCK, { vehicle: "b" }), 41],
    ["a place the person picked", last("Work", { vehicle: "a" }), 41],
  ])("%s", async (_, trip, lat) => {
    writeLastTrip(trip);
    const r = await open();
    expect(r.current.origin?.lat).toBe(lat);
    expect(r.current.destination?.label).toBe("X");
  });
  it("another truck's place at home", async () => {
    vi.spyOn(backend, "homeLocationGet").mockResolvedValue({ set: true, latitude: 41, longitude: -100, label: "Casa" } as never);
    writeLastTrip(last("Casa", { vehicle: "a" }));
    expect((await open()).current.origin?.lat).toBe(35);
  });
  it("also from the form kept across a reload", async () => {
    savePlannerDraft({ ...last(TRUCK, { vehicle: "a" }), overnightFlags: [], overnightOpts: {}, maxOvernightSoCPct: 80, overnightDepartureLocal: "08:00", overnightL2Kw: 11, startingSoc: "", departureAt: "", routePrefs: {} } as unknown as PlannerDraft);
    expect((await open()).current.origin?.lat).toBe(35);
  });
});

it("plans the rest of a trip saved with another truck for the picked one", async () => {
  const request = { vehicle_id: "a", pack_kwh: 135, starting_soc: 70, start_at: "2026-10-20T13:00:00Z", tz: "UTC", tesla_ok: false, origin: { ...at.a, label: "A" }, days: [{ end: { lat: 40, lon: -99, label: "N" } }, { end: { lat: 39, lon: -98, label: "X" } }] };
  const saved = { id: "s", name: "T", inputs: { origin: request.origin, destination: { lat: 39, lon: -98, label: "X" }, extra_stops: [{ lat: 40, lon: -99, label: "N" }], overnight_flags: [true] }, plan: { kind: "multiday", request, days: [{ index: 1 }, { index: 2 }], total: {} }, created_at: "", updated_at: "" };
  const r = await open();
  act(() => r.current.loadSavedTrip(saved as unknown as SavedTrip));
  await waitFor(() => expect(r.current.multidaySnapshot).toBeTruthy());
  expect(r.current.replanBase()).toMatchObject({ vehicle_id: "b", pack_kwh: 105, days: request.days });
});
