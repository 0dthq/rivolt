import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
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

describe("a first plan ends Now's plan-a-trip offer", () => {
  it.each(["planMutation", "multidayMutation"] as const)("%s", async (which) => {
    const { result } = renderHook(() => usePlanner(), { wrapper });
    await waitFor(() => expect(backend.whoami).toHaveBeenCalled());
    act(() => {
      result.current.setOrigin({ lat: 41.2, lon: -100.5, label: "A" });
      result.current.setDestination({ lat: 40.1, lon: -99.2, label: "B" });
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    act(() => result.current[which].mutate());
    await waitFor(() => expect(backend.dismissProPrompt).toHaveBeenCalledWith("plan_offer"));
  });
});
