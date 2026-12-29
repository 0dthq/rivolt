import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { usePlanner } from "./usePlanner";
import { planErrorCopy } from "./plannerHelpers";
import { backend } from "../lib/api";

// The server answers 200 to a plan by days whatever happens to a day: with the days it has, and which one failed. Such an answer does not take the
// place of a whole plan.
function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}
const [A, N, B] = [{ lat: 41.2, lon: -100.5, label: "A" }, { lat: 40.8, lon: -99.9, label: "N" }, { lat: 40.1, lon: -99.2, label: "B" }];
const total = { distance_meters: 0, drive_duration_sec: 0, charging_duration_sec: 0 };
const one = { Routes: [{ Waypoints: [], TotalDriveDistanceMeters: 1, TotalDriveDurationSec: 1, TotalChargingDurationSec: 0 }] };
const day = (index: number, reached = true) => ({ index, plan: one, depart_at: "2026-11-18T15:00:00Z", arrive_at: "2026-11-18T22:00:00Z", destination_reached: reached });
const whole = { days: [day(1), day(2)], total };
const day2Failed = { days: [day(1)], total, failed_day: 2, error: "day 2 could not be planned", error_reason: "No charger in range." };
const day1Failed = { days: [], total, failed_day: 1, error: "day 1 could not be planned", error_class: "rate_limited" };
const day1Short = { days: [day(1, false)], total, failed_day: 2, error: "Day 1 doesn't get there." };

const answer = (days: unknown) => vi.spyOn(backend, "planTripMultiday").mockImplementation(async () => structuredClone(days) as never);
const answerOne = (plan: unknown) => vi.spyOn(backend, "planTrip").mockImplementation(async () => structuredClone(plan) as never);

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(backend, "whoami").mockResolvedValue({ plan: "pro" } as never);
  vi.spyOn(backend, "dismissProPrompt").mockResolvedValue(undefined as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function planner() {
  const { result } = renderHook(() => usePlanner(), { wrapper });
  act(() => {
    result.current.setOrigin(A);
    result.current.setDestination(B);
  });
  const night = (on: boolean) => act(() => {
    result.current.setExtraStops(on ? [N] : []);
    result.current.setOvernightFlags(on ? [true] : []);
  });
  const run = async (which: "planMutation" | "multidayMutation") => {
    act(() => result.current[which].mutate());
    await waitFor(() => expect(result.current[which].isPending).toBe(false));
  };
  const shown = () => result.current.shownPlan ?? result.current.multiday;
  return { result, night, run, shown };
}

describe("an answer without the whole trip", () => {
  for (const [what, failed, says] of [
    ["the second day failed", day2Failed, "Day 2 couldn't be planned: No charger in range."],
    ["the first day failed", day1Failed, "Day 1 couldn't be planned: Rivian's planner didn't return a route."],
    ["a day is missing and none is named", { days: [day(1)], total }, "Day 2 couldn't be planned: Rivian's planner didn't return a route."],
  ] as const) {
    it(`leaves the days on screen and says why: ${what}`, async () => {
      const p = await planner();
      p.night(true);
      answer(whole);
      await p.run("multidayMutation");
      const was = p.shown();
      expect(p.result.current.multiday?.days).toHaveLength(2);
      answer(failed);
      await p.run("multidayMutation");
      expect(p.shown()).toBe(was);
      expect(planErrorCopy(p.result.current.multidayMutation.error)).toEqual({ title: says, detail: "" });
    });

    it(`leaves a plan of one day on screen when a night was added: ${what}`, async () => {
      const p = await planner();
      answerOne(one);
      await p.run("planMutation");
      const was = p.shown();
      expect(was).toBeTruthy();
      p.night(true);
      answer(failed);
      await p.run("multidayMutation");
      expect(p.shown()).toBe(was);
      expect(planErrorCopy(p.result.current.multidayMutation.error).title).toBe(says);
    });
  }

  it("leaves the days on screen when the trip without its night comes back without a route", async () => {
    const p = await planner();
    p.night(true);
    answer(whole);
    await p.run("multidayMutation");
    const was = p.shown();
    p.night(false);
    answerOne({ Routes: [] });
    await p.run("planMutation");
    expect(p.shown()).toBe(was);
    expect(planErrorCopy(p.result.current.planMutation.error).title).toBe("Rivian's planner didn't return a route.");
  });

  it("is shown when there is no plan yet, and gives way to the next answer", async () => {
    const p = await planner();
    p.night(true);
    answer(day2Failed);
    await p.run("multidayMutation");
    expect(p.result.current.multiday?.days).toHaveLength(1);
    expect(p.result.current.multidayMutation.error).toBeNull();
    answer(day1Failed);
    await p.run("multidayMutation");
    expect(p.result.current.multiday?.failed_day).toBe(1);
    answer(whole);
    await p.run("multidayMutation");
    expect(p.result.current.multiday?.days).toHaveLength(2);
  });

  // Every day was planned as far as it goes: this is the plan, and the page says where the truck runs out.
  it("is shown when the truck doesn't get through a day", async () => {
    const p = await planner();
    p.night(true);
    answer(whole);
    await p.run("multidayMutation");
    answer(day1Short);
    await p.run("multidayMutation");
    expect(p.result.current.multiday?.days).toHaveLength(1);
    expect(p.result.current.multidayMutation.error).toBeNull();
  });
});

// Kept before plans named their zone, with a time on the person's own clock.
it("an older saved plan keeps the clock and the moment it was planned with when the form's departure changes", async () => {
  const p = await planner();
  const saved = { id: "s", name: "T", created_at: "", updated_at: "", inputs: { origin: A, destination: B, extra_stops: [], overnight_flags: [], departure_at: "2026-11-18T09:00" }, plan: one };
  act(() => p.result.current.loadSavedTrip(saved as never));
  await waitFor(() => expect(p.result.current.shownPlan).toBeTruthy());
  const plan = p.result.current.shownPlan!;
  const was = p.result.current.departureOf(plan);
  expect(was).toMatchObject({ clock: "yours", at: new Date("2026-11-18T09:00").toISOString() });
  act(() => p.result.current.setDepartureAt("2026-11-19T10:00", "start"));
  expect(p.result.current.departureClock).toBe("start");
  expect(p.result.current.departureOf(plan)).toEqual(was);
});
