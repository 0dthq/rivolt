// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { backend, type SavedTrip } from "../lib/api";
import { savePlannerDraft, type PlannerDraft } from "./plannerDraft";
import { planErrorCopy, writeLastTrip, type LastTrip } from "./plannerHelpers";
import { forThisTruck, plannedTripOf } from "./sendTrip";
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

describe("both trucks' changes together", () => {
  const home = { set: true, latitude: 35, longitude: -90, label: "Casa" };

  it("asks for a stop when a change of truck leaves the form from Home to Home", async () => {
    vi.spyOn(backend, "homeLocationGet").mockResolvedValue(home as never);
    const plan = vi.spyOn(backend, "planTrip");
    // Planned with the other truck, from where it was, to home. The picked one stands at home.
    writeLastTrip({ ...last(TRUCK, { vehicle: "a" }), destination: { ...at.b, label: "Casa" } });
    const r = await open();
    await waitFor(() => expect(r.current.origin?.lat).toBe(35));
    expect(r.current.destination?.lat).toBe(35);
    let said: unknown;
    await act(async () => { said = await r.current.planForm().catch((e: unknown) => e); });
    expect((said as Error).message).toBe("From and To are the same place. Add a stop to plan a round trip.");
    expect(r.current.needsStop).toBe(true);
    expect(plan).not.toHaveBeenCalled();
  });

  it("starts at the charge of the picked truck, by its own limit and home charges", async () => {
    vi.spyOn(backend, "homeLocationGet").mockResolvedValue(home as never);
    const states: Record<string, object> = { a: { battery_level_pct: 90, charge_target_pct: 95 }, b: { battery_level_pct: 40, charge_target_pct: 70 } };
    vi.spyOn(backend, "vehicleState").mockImplementation(async (id: string) => states[id] as never);
    const charges = vi.spyOn(backend, "charges").mockResolvedValue([{ VehicleID: "b", place_auto: "home", EnergyAddedKWh: 20, AvgPowerKW: 11 }] as never);
    const plan = vi.spyOn(backend, "planTrip").mockResolvedValue({ Routes: [{ Waypoints: [] }] } as never);
    writeLastTrip(last("Work", { vehicle: "b" }));
    const r = await open();
    act(() => { r.current.setOrigin({ ...at.b, label: "Casa" }); r.current.setDepartureAt(new Date(Date.now() + 48 * 3_600_000).toISOString().slice(0, 16)); });
    await act(async () => { await r.current.planForm(); });
    expect(new Set(charges.mock.calls.map((c) => c[1]))).toEqual(new Set(["b"]));
    expect(plan.mock.calls[0][0]).toMatchObject({ vehicle_id: "b", pack_kwh: 105, starting_soc: 70 });
  });

  it("the line over the result keeps the charge the plan was made with, also for a trip saved with the other truck", async () => {
    vi.spyOn(backend, "homeLocationGet").mockResolvedValue(home as never);
    vi.spyOn(backend, "vehicleState").mockImplementation(async (id: string) => (id === "a" ? { battery_level_pct: 90, charge_target_pct: 95 } : { battery_level_pct: 40, charge_target_pct: 70 }) as never);
    vi.spyOn(backend, "charges").mockResolvedValue([{ VehicleID: "b", place_auto: "home", EnergyAddedKWh: 20, AvgPowerKW: 11 }] as never);
    vi.spyOn(backend, "planTrip").mockResolvedValue({ Routes: [{ Waypoints: [] }] } as never);
    writeLastTrip(last("Work", { vehicle: "b" }));
    const r = await open();
    act(() => { r.current.setOrigin({ ...at.b, label: "Casa" }); r.current.setDepartureAt(new Date(Date.now() + 48 * 3_600_000).toISOString().slice(0, 16)); });
    await act(async () => { await r.current.planForm(); });
    expect(r.current.routeSummary).toContain(" · 70%");
    // Leaving now would start at 40%: that is the form's, the plan on screen was made with 70%.
    act(() => r.current.setDepartureAt(""));
    expect(r.current.autoStart?.soc).toBe(40);
    expect(r.current.lineSoc).toBe("70");
    // Saved when the other truck was picked, and planned from its 88%.
    const saved = { id: "s", name: "T", inputs: { origin: { ...at.a, label: "A" }, destination: { lat: 39, lon: -98, label: "X" } }, plan: { Routes: [{ Waypoints: [{ DepartureSoC: 88 }, {}] }] }, created_at: "", updated_at: "" };
    act(() => r.current.loadSavedTrip(saved as unknown as SavedTrip));
    await waitFor(() => expect(r.current.loadedSnapshot).toBeTruthy());
    expect(r.current.lineSoc).toBe("88");
    expect(r.current.routeSummary).toContain(" · 88%");
  });
});

it("plans the rest of a trip saved with another truck for the picked one", async () => {
  const request = { vehicle_id: "a", pack_kwh: 135, starting_soc: 70, start_at: "2026-10-20T13:00:00Z", tz: "UTC", tesla_ok: false, origin: { ...at.a, label: "A" }, days: [{ end: { lat: 40, lon: -99, label: "N" } }, { end: { lat: 39, lon: -98, label: "X" } }] };
  const saved = { id: "s", name: "T", inputs: { origin: request.origin, destination: { lat: 39, lon: -98, label: "X" }, extra_stops: [{ lat: 40, lon: -99, label: "N" }], overnight_flags: [true] }, plan: { kind: "multiday", request, days: [{ index: 1, plan: {} }, { index: 2, plan: {} }], total: {} }, created_at: "", updated_at: "" };
  const r = await open();
  act(() => r.current.loadSavedTrip(saved as unknown as SavedTrip));
  await waitFor(() => expect(r.current.multidaySnapshot).toBeTruthy());
  expect(r.current.replanBase()).toMatchObject({ vehicle_id: "b", pack_kwh: 105, days: request.days });
});

describe("Plan pressed before the truck list is here", () => {
  const trucks = { vehicles: [{ id: "1", rivian_vehicle_id: "a", pack_kwh: 135 }, { id: "2", rivian_vehicle_id: "b", pack_kwh: 105 }] };
  const early = async (trip: LastTrip, nights: boolean) => {
    const asked: { come: () => void; fail: () => void }[] = []; // the page's own and the press's
    vi.spyOn(backend, "listOwnedVehicles").mockImplementation(() => new Promise((res, rej) => { asked.push({ come: () => res(trucks as never), fail: () => rej(new Error("down")) }); }));
    const one = vi.spyOn(backend, "planTrip").mockResolvedValue({ Routes: [{ Waypoints: [] }] } as never);
    const days = vi.spyOn(backend, "planTripMultiday").mockResolvedValue({ days: [{ index: 1, plan: { Routes: [{ Waypoints: [] }] } }], total: {} } as never);
    writeLastTrip(trip);
    const { result } = renderHook(() => usePlanner(), { wrapper });
    await waitFor(() => expect(result.current.destination?.label).toBe("X"));
    if (nights) act(() => { result.current.setExtraStops([{ lat: 40.5, lon: -99.5, label: "N" }]); result.current.setOvernightFlags([true]); });
    let done: Promise<unknown> = Promise.resolve();
    await act(async () => { done = result.current.planForm().catch((e: unknown) => e); await new Promise((r) => setTimeout(r, 20)); });
    const sent = nights ? days : one;
    expect(sent).not.toHaveBeenCalled();
    return { result, sent, onlyPage: () => act(async () => { asked[0].come(); await Promise.resolve(); asked.slice(1).forEach((a) => a.fail()); await done; }), come: () => act(async () => { asked.forEach((a) => a.come()); await done; }), fail: () => act(async () => { asked.forEach((a) => a.fail()); await done; }), done: () => done };
  };
  const routeOf = (r: ReturnType<typeof usePlanner>, nights: boolean) => (nights ? r.multidayMutation.data?.days[0].plan.Routes?.[0] : r.planMutation.data?.Routes?.[0]);

  it.each([[false], [true]])("waits and plans for the picked one (nights: %s)", async (nights) => {
    const t = await early(last("Work", { vehicle: "b" }), nights);
    await t.come();
    expect(await t.done()).not.toBeInstanceOf(Error);
    expect(t.sent).toHaveBeenCalledOnce();
    expect(t.sent.mock.calls[0][0]).toMatchObject({ vehicle_id: "b", pack_kwh: 105 });
    await waitFor(() => expect(plannedTripOf(routeOf(t.result.current, nights))).toBeTruthy());
    expect(plannedTripOf(routeOf(t.result.current, nights))?.anyTruck).toBeUndefined();
    expect(forThisTruck(plannedTripOf(routeOf(t.result.current, nights))!, 2)).toBe(true);
  });
  it.each([[false], [true]])("still plans when the list fails, and marks the plan as for any truck (nights: %s)", async (nights) => {
    const t = await early(last("Work", { vehicle: "b" }), nights);
    await t.fail();
    expect(t.sent).toHaveBeenCalledOnce();
    expect((t.sent.mock.calls[0][0] as { vehicle_id?: string }).vehicle_id).toBeUndefined();
    await waitFor(() => expect(plannedTripOf(routeOf(t.result.current, nights))?.anyTruck).toBe(true));
    const made = plannedTripOf(routeOf(t.result.current, nights))!;
    expect([forThisTruck(made, 2), forThisTruck(made, 1)]).toEqual([false, true]);
  });
  it.each([[false], [true]])("leaves the start charge to the server instead of taking another truck's (nights: %s)", async (nights) => {
    vi.spyOn(backend, "homeLocationGet").mockResolvedValue({ set: true, latitude: 35, longitude: -90, label: "Casa" } as never);
    vi.spyOn(backend, "vehicleState").mockImplementation(async (id: string) => (id === "a" ? { battery_level_pct: 90, charge_target_pct: 95 } : { battery_level_pct: 40, charge_target_pct: 70 }) as never);
    const t = await early({ ...last("Casa", { vehicle: "b" }), origin: { ...at.b, label: "Casa" } }, nights);
    await t.come();
    expect(t.sent.mock.calls[0][0]).toMatchObject({ vehicle_id: "b" });
    expect((t.sent.mock.calls[0][0] as { starting_soc?: number }).starting_soc).toBeUndefined();
    // Once the truck is known the line says that truck's charge, never the other one's.
    await waitFor(() => expect(t.result.current.stateQuery.data?.battery_level_pct).toBe(40));
    expect(t.result.current.lineSoc).toBe("");
  });
  it("takes the page's list when only the press's own request fails", async () => {
    const t = await early(last("Work", { vehicle: "b" }), false);
    await t.onlyPage();
    expect(t.sent.mock.calls[0][0]).toMatchObject({ vehicle_id: "b", pack_kwh: 105 });
  });
  it("does not plan from the other truck's place", async () => {
    const t = await early(last(TRUCK, { vehicle: "a" }), false);
    await t.come();
    expect(t.sent).not.toHaveBeenCalled();
    expect(planErrorCopy(await t.done()).title).toBe("The start was your other truck's place.");
    await waitFor(() => expect(t.result.current.origin?.lat).toBe(35));
  });
});
