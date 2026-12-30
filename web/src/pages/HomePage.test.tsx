import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import HomePage from "./HomePage";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { SETTLE_MAX_MS } from "../lib/useSettled";

// The truck's state is answered only when the test says so; everything else at once.
function renderNow({ noteAfterMs = 0, drivesAfterMs = 0, drives = [] as object[], truck = true } = {}) {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const day = { day: "2026-01-01T00:00:00Z", asleep_h: 20, idle_awake_h: 1, sleeps: 3, failed_sleeps: 4 };
  const answer = stubFetchRoutes({
    "/api/settings/rivian*": { body: { enabled: true, authenticated: truck } },
    "/api/vehicles/owned": { body: { vehicles: [{ id: "veh-1", rivian_vehicle_id: "veh-1" }] } },
    "/api/vehicles": { body: [{ id: "veh-1", vin: "SAMPLE0000000001", name: "Sample", model: "R1S", pack_kwh: 135 }] },
    "/api/sleep-activity": { body: [day] },
    "/api/drives": { body: drives },
    "/api/charges": { body: [] },
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/state/")) return new Promise<Response>(() => {});
    if (url.includes("/api/drives") && drivesAfterMs) await new Promise((r) => setTimeout(r, drivesAfterMs));
    if (url.includes("/api/sleep-activity") && noteAfterMs) await new Promise((r) => setTimeout(r, noteAfterMs));
    return answer(input);
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <HomePage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const pageShown = () => !document.documentElement.hasAttribute("data-settling");
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

describe("Now while it loads", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows a note that was in before the page stopped waiting", async () => {
    vi.useFakeTimers();
    renderNow();
    await wait(SETTLE_MAX_MS + 100);
    expect(pageShown()).toBe(true);
    expect(screen.getByText("Not staying asleep:")).toBeInTheDocument();
  });

  // A warning that comes late is still shown, but where it moves nothing that is on screen.
  it("puts a note that comes after the page is shown below the month", async () => {
    vi.useFakeTimers();
    renderNow({ noteAfterMs: SETTLE_MAX_MS + 1_000 });
    await wait(SETTLE_MAX_MS + 2_000);
    expect(pageShown()).toBe(true);
    const note = screen.getByText("Not staying asleep:");
    expect(screen.getByTestId("now-month").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("puts a note that was in before the page was shown above the month", async () => {
    vi.useFakeTimers();
    renderNow();
    await wait(SETTLE_MAX_MS + 100);
    const note = screen.getByText("Not staying asleep:");
    expect(screen.getByTestId("now-month").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it("does not count coming to the front while the page is still waited for", async () => {
    vi.useFakeTimers();
    renderNow({ noteAfterMs: SETTLE_MAX_MS + 1_000 });
    await wait(2_000);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await wait(SETTLE_MAX_MS);
    const note = screen.getByText("Not staying asleep:");
    expect(screen.getByTestId("now-month").compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // Early in a month with nothing in it yet, the drives decide which period the page reads: the note for the one they replace is not it.
  it("does not show a note and take it back when the drives settle the period late", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-03T12:00:00Z"));
    renderNow({ noteAfterMs: 1_000, drivesAfterMs: SETTLE_MAX_MS + 2_000, drives: [{ ID: "d1", StartedAt: "2025-12-20T10:00:00Z", EndedAt: "2025-12-20T11:00:00Z", DistanceMi: 10 }] });
    let seen = false;
    for (let t = 0; t <= SETTLE_MAX_MS + 4_000; t += 100) {
      await wait(100);
      const on = pageShown() && !!screen.queryByText("Not staying asleep:");
      expect(seen && !on, `the note was taken back at ${t} ms`).toBe(false);
      seen ||= on;
    }
  });

  // With no truck connected the list of trucks is never asked for: its query is "pending" for good, and held a placeholder for good.
  it("leaves no placeholder when there is no truck to read", async () => {
    vi.useFakeTimers();
    renderNow({ truck: false });
    await wait(SETTLE_MAX_MS + 100);
    expect(screen.queryByTestId("now-skeleton")).not.toBeInTheDocument();
  });
});
