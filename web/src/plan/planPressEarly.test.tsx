import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { usePlanner } from "./usePlanner";
import { backend } from "../lib/api";

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={qc}>
      <MemoryRouter>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 404 })));
  vi.spyOn(backend, "whoami").mockResolvedValue({ plan: "pro" } as never);
  vi.spyOn(backend, "planTrip").mockResolvedValue({ Routes: [] } as never);
  vi.spyOn(backend, "planTripMultiday").mockResolvedValue({ days: [] } as never);
  vi.spyOn(backend, "dismissProPrompt").mockResolvedValue(undefined as never);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// Plan can be pressed as soon as the screen shows both places, before the effects of that render have run. A microtask queued by a layout effect is that moment, as a tap would be.
describe("a press in the render that first shows the trip plans that trip", () => {
  it.each([false, true])("with a night: %s", async (night) => {
    const { result } = renderHook(
      () => {
        const planner = usePlanner();
        const pressed = useRef(false);
        useLayoutEffect(() => {
          if (pressed.current || !planner.origin || !planner.destination) return;
          pressed.current = true;
          // React runs the effects in the same task while its 5 ms slice lasts: use the slice up, so the press comes first.
          const until = performance.now() + 10;
          while (performance.now() < until);
          queueMicrotask(() => planner.planForm().catch(() => undefined));
        });
        return planner;
      },
      { wrapper },
    );
    await waitFor(() => expect(backend.whoami).toHaveBeenCalled());
    // Outside act: act would run the effects before the press. A browser runs them a task later.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    if (night) {
      result.current.setExtraStops([{ lat: 40.6, lon: -99.9, label: "C" }]);
      result.current.setOvernightFlags([true]);
    }
    result.current.setTargetSoc("35");
    await new Promise((r) => setTimeout(r, 20));
    // The two places last: the render that first shows them is the one that turns Plan on.
    result.current.setOrigin({ lat: 41.2, lon: -100.5, label: "A" });
    result.current.setDestination({ lat: 40.1, lon: -99.2, label: "B" });
    const asked = night ? backend.planTripMultiday : backend.planTrip;
    await waitFor(() => expect(asked).toHaveBeenCalledWith(expect.objectContaining({ target_arrival_soc_percent: 35 })));
  });
});
