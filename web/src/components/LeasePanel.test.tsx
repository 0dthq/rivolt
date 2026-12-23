import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LeasePanel } from "./LeasePanel";

const TERMS = { start_date: "2024-11-03", end_date: "2027-11-03", start_odometer_mi: 12, allowed_miles_total: 36000, overage_per_mile: 0.25, currency: "USD" };

function server(stored: typeof TERMS | null, gate?: Promise<void>) {
  const state = { stored, gets: 0, failReads: false };
  const res = (body: unknown) => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) }) as unknown as Response;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/owned")) return res({ vehicles: [{ id: "o1", rivian_vehicle_id: "v1", display_name: "Truck" }] });
      if (init?.method === "PUT") {
        state.stored = JSON.parse(String(init.body));
        return res(state.stored);
      }
      state.gets++;
      await gate;
      if (state.failReads) return { ok: false, status: 500, headers: { get: () => null }, text: async () => "no" } as unknown as Response;
      return res(state.stored);
    }),
  );
  return state;
}

const renderPanel = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <LeasePanel />
    </QueryClientProvider>,
  );

const value = (label: RegExp) => (screen.getByLabelText(label) as HTMLInputElement).value;
const type = (label: RegExp, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });

describe("LeasePanel", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("keeps what was typed while the lease was loading, and fills the rest", async () => {
    let release = () => {};
    server(TERMS, new Promise<void>((r) => (release = r)));
    renderPanel();
    await screen.findByLabelText(/^Lease start/);
    type(/Miles allowed/, "45000");
    release();
    await vi.waitFor(() => expect(value(/^Lease start/)).toBe("2024-11-03"));
    expect(value(/Miles allowed/)).toBe("45000");
  });

  it("keeps the Saved note after the saved lease reloads, until the next edit", async () => {
    const s = server(TERMS);
    renderPanel();
    await vi.waitFor(() => expect(value(/^Lease start/)).toBe("2024-11-03"));
    type(/Miles allowed/, "45000");
    const before = s.gets;
    fireEvent.click(screen.getByRole("button", { name: "Save lease" }));
    await screen.findByText(/^Saved\./);
    await vi.waitFor(() => expect(s.gets).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText(/^Saved\./)).toBeInTheDocument();
    expect(value(/Miles allowed/)).toBe("45000");
    type(/Miles allowed/, "46000");
    expect(screen.queryByText(/^Saved\./)).toBeNull();
  });

  it("keeps the saved entries on screen when the reload after a save fails", async () => {
    const s = server(TERMS);
    renderPanel();
    await vi.waitFor(() => expect(value(/^Lease start/)).toBe("2024-11-03"));
    type(/Miles allowed/, "45000");
    s.failReads = true;
    const before = s.gets;
    fireEvent.click(screen.getByRole("button", { name: "Save lease" }));
    await screen.findByText(/^Saved\./);
    await vi.waitFor(() => expect(s.gets).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 50));
    expect(value(/Miles allowed/)).toBe("45000");
  });
});
