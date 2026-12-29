// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { backend, type SavedTripActive, type TripPlanMultidayRequest } from "../lib/api";
import { ReplanFromHere } from "./ReplanFromHere";

const base = { vehicle_id: "b", start_at: "2026-10-20T13:00:00Z", tz: "UTC", origin: { lat: 41, lon: -100, label: "A" }, days: [{ end: { lat: 40, lon: -99, label: "N" } }, { end: { lat: 39, lon: -98, label: "X" } }] } as unknown as TripPlanMultidayRequest;
const active = (soc: number) => ({ version: 1, saved_trip_id: "s", kind: "multiday", day_count: 2, state: "active", current_day: 1, remaining_days: 2, phase: "driving", position: { lat: 41, lon: -100, soc, at: new Date().toISOString() }, vias_passed: [] }) as unknown as SavedTripActive;
const retry = vi.fn();
const view = (qc: QueryClient, trucks: "ready" | "loading" | "failed", vehicleID?: string) => (
  <QueryClientProvider client={qc}>
    <MemoryRouter>
      <ReplanFromHere tripId="s" vehicleID={vehicleID} trucks={trucks} onRetryTrucks={retry} opened={1} days={[]} base={() => base} onPlanned={() => undefined} />
    </MemoryRouter>
  </QueryClientProvider>
);
const button = () => screen.getByRole<HTMLButtonElement>("button", { name: "Re-plan from here" });

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("says so while the trucks load or when they can't be, and offers nothing until the picked truck's place is here", async () => {
  let answer: (a: SavedTripActive) => void = () => undefined;
  const ask = vi.spyOn(backend, "savedTripActive").mockImplementation((_, id) => (id ? new Promise((r) => { answer = r; }) : Promise.resolve(active(11))));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { rerender } = render(view(qc, "loading"));
  expect((await screen.findByRole("status")).textContent).toBe("Loading your truck…");
  expect(button().disabled).toBe(true);

  rerender(view(qc, "failed"));
  expect(screen.getByRole("alert").textContent).toContain("Your trucks couldn't be loaded, so Rivolt can't re-plan from here.");
  expect(button().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledOnce();

  // The list is here; the place on hand is still the other truck's.
  rerender(view(qc, "ready", "b"));
  await waitFor(() => expect(ask).toHaveBeenLastCalledWith("s", "b"));
  expect(screen.getByRole("status")).toBeTruthy();
  expect(button().disabled).toBe(true);
  answer(active(61));
  await waitFor(() => expect(button().disabled).toBe(false));
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.click(button());
  expect(screen.getByRole("group", { name: "Confirm re-plan" }).textContent).toContain("(61%)");

  // The picked truck turns out to be another one with the question open.
  const go = () => screen.getByRole<HTMLButtonElement>("button", { name: "Re-plan" });
  expect(go().disabled).toBe(false);
  rerender(view(qc, "ready", "c"));
  await waitFor(() => expect(go().disabled).toBe(true));
});

// The server answers 200 also when a day could not be planned.
const two = [{ index: 1, plan: {} }, { index: 2, plan: {} }] as never[];
const replan = async (resp: object) => {
  vi.spyOn(backend, "savedTripActive").mockResolvedValue(active(61));
  vi.spyOn(backend, "planTripMultiday").mockResolvedValue({ total: { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 }, ...resp } as never);
  const planned = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <ReplanFromHere tripId="s" vehicleID="b" trucks="ready" opened={1} days={two} base={() => base} onPlanned={planned} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Re-plan from here" }));
  fireEvent.click(screen.getByRole("button", { name: "Re-plan" }));
  await waitFor(() => expect(backend.planTripMultiday).toHaveBeenCalled());
  return planned;
};
it.each([
  ["a later day failed", { days: [{ index: 1, plan: {} }], failed_day: 2, error_reason: "No charger in range." }, "Day 2 couldn't be planned: No charger in range."],
  ["nothing could be planned", { days: [], failed_day: 1, error_class: "rate_limited" }, "Day 1 couldn't be planned: Rivian's planner didn't return a route."],
])("keeps the days on screen and says why when %s", async (_, resp, says) => {
  const planned = await replan(resp);
  expect(await screen.findByText(says)).toBeTruthy();
  expect(planned).not.toHaveBeenCalled();
});
it.each([
  ["all its days", { days: [{ index: 1, plan: {} }, { index: 2, plan: {} }] }],
  ["a day the truck doesn't get through", { days: [{ index: 1, plan: {}, destination_reached: false }], failed_day: 2 }],
])("shows an answer with %s", async (_, resp) => {
  const planned = await replan(resp);
  await waitFor(() => expect(planned).toHaveBeenCalledOnce());
});
