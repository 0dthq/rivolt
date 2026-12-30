import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import HomePage from "./HomePage";
import { stubFetchRoutes } from "../test/fetchRoutes";
import { SETTLE_MAX_MS } from "../lib/useSettled";

// The truck's state is answered only when the test says so; everything else at once.
function renderNow({ noteAfterMs = 0 } = {}) {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const day = { day: "2026-01-01T00:00:00Z", asleep_h: 20, idle_awake_h: 1, sleeps: 3, failed_sleeps: 4 };
  const answer = stubFetchRoutes({
    "/api/settings/rivian*": { body: { enabled: true, authenticated: true } },
    "/api/vehicles/owned": { body: { vehicles: [{ id: "veh-1", rivian_vehicle_id: "veh-1" }] } },
    "/api/vehicles": { body: [{ id: "veh-1", vin: "SAMPLE0000000001", name: "Sample", model: "R1S", pack_kwh: 135 }] },
    "/api/sleep-activity": { body: [day] },
    "/api/drives": { body: [] },
    "/api/charges": { body: [] },
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/state/")) return new Promise<Response>(() => {});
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

describe("Now: the sleep note and a card that is late", () => {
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

  it("holds a note that comes after the page is shown until the card is in", async () => {
    vi.useFakeTimers();
    renderNow({ noteAfterMs: SETTLE_MAX_MS + 1_000 });
    await wait(SETTLE_MAX_MS + 2_000);
    expect(pageShown()).toBe(true);
    expect(screen.queryByText("Not staying asleep:")).not.toBeInTheDocument();
  });
});
