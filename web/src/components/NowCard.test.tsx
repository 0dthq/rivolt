import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import NowCard from "./NowCard";
import { stubFetchRoutes } from "../test/fetchRoutes";
import stateShape from "../../../ios/RivoltTests/Fixtures/state_prod_shape.json";
import nowShape from "../../../ios/RivoltTests/Fixtures/now_prod_shape.json";

const WOKE = "Sample woke up 4 times today.";

// A parked truck whose day record counts 4 short sleeps. /now answers as `reads` says, in order (the last one repeats).
function renderCard(reads: number[]) {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  const at = new Date().toISOString();
  const answer = stubFetchRoutes({
    "/api/state/veh-1": { body: { ...stateShape, vehicle_id: "veh-1", at, gear: "P", speed_kph: 0, power_state: "ready" } },
    "/api/sleep-activity": { body: [{ day: at, asleep_h: 20, idle_awake_h: 1, sleeps: 6, failed_sleeps: 4 }] },
  });
  let asked = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (!String(input).includes("/api/vehicles/veh-1/now")) return answer(input);
    const status = reads[Math.min(asked++, reads.length - 1)];
    const body = status === 200 ? { ...nowShape, at, failed_sleeps_6h: 0 } : "no";
    return { ok: status === 200, status, headers: { get: () => "application/json" }, text: async () => JSON.stringify(body), json: async () => body } as unknown as Response;
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <NowCard vehicleID="veh-1" vehicleName="Sample" packKwh={135} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const shown = () => !!screen.queryByText(WOKE);

describe("the Now card's wake-up line", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  // It used to fill in from the day's record after a failed read, and was taken back at the next poll.
  it("is not added by a failed read", async () => {
    vi.useFakeTimers();
    renderCard([500, 200]);
    await wait(1_000);
    expect(screen.getByRole("region", { name: "Now" })).toBeInTheDocument();
    expect(shown()).toBe(false);
    await wait(15_000);
    expect(shown()).toBe(false);
  });

  // A server with no /now: the day's record is all there is, and a failed read later does not take its line away.
  it("comes from the day's record on a server with no /now, and stays through a failed read", async () => {
    vi.useFakeTimers();
    renderCard([404, 500]);
    await wait(1_000);
    expect(shown()).toBe(true);
    await wait(15_000);
    expect(shown()).toBe(true);
  });
});
