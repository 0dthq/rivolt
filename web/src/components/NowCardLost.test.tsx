import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import NowCard from "./NowCard";
import { backend } from "../lib/api";
import { stubFetchRoutes } from "../test/fetchRoutes";
import stateShape from "../../../ios/RivoltTests/Fixtures/state_prod_shape.json";

vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), useDesignPreview: (k: string) => k === "now_v2" || k === "now_drive_graph" }));
vi.mock("./DriveGraph", async (orig) => ({
  ...(await orig<typeof import("./DriveGraph")>()),
  DriveGraph: (p: { series: { speed: { x: number }[] } | null }) => <div data-testid="graph-end">{p.series ? new Date(p.series.speed.at(-1)!.x).toISOString() : ""}</div>,
}));

describe("the Now card for a truck out of signal mid-drive", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws and counts the drive up to when it was last seen", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      disconnect() {}
    });
    const fix = Date.now() - 20 * 60_000;
    const started = fix - 600_000;
    const heard = (at: number) =>
      stubFetchRoutes({
        "/api/state/veh-1": { body: { ...stateShape, vehicle_id: "veh-1", at: new Date().toISOString(), gear: "D", speed_kph: 80, power_state: "go", location_fix_at: new Date(at).toISOString() } },
      });
    heard(fix);
    // The server's open drive runs on with every re-sent snapshot: half an hour here.
    vi.spyOn(backend, "liveDrive").mockResolvedValue({ started_at: new Date(started).toISOString(), elapsed_sec: 1800, distance_mi: 6, soc_used_pct: 3, energy_used_kwh: 2, start_odometer_mi: stateShape.odometer_km * 0.6213711922 } as never);
    vi.spyOn(backend, "samples").mockResolvedValue(Array.from({ length: 151 }, (_, i) => ({ At: new Date(started + i * 10_000).toISOString(), SpeedMph: 30, BatteryLevelPct: 60 })) as never);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <NowCard vehicleID="veh-1" vehicleName="Sample" packKwh={135} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("10 min")).toBeTruthy();
    expect(screen.getByTestId("graph-end").textContent).toBe(new Date(fix).toISOString());
    expect(screen.getByText(/^Last seen driving/)).toBeTruthy();

    // Back in signal, further down the road: the card says Driving again by itself, with the whole distance and the graph up to now.
    const back = Date.now();
    heard(back);
    vi.mocked(backend.liveDrive).mockResolvedValue({ started_at: new Date(started).toISOString(), elapsed_sec: 1800, distance_mi: 24, soc_used_pct: 9, energy_used_kwh: 8, start_odometer_mi: stateShape.odometer_km * 0.6213711922 } as never);
    vi.mocked(backend.samples).mockResolvedValue(Array.from({ length: 181 }, (_, i) => ({ At: new Date(back - (180 - i) * 10_000).toISOString(), SpeedMph: 45, BatteryLevelPct: 55 })) as never);
    await act(() => qc.invalidateQueries());
    expect(await screen.findByText(/^Driving/)).toBeTruthy();
    expect(screen.queryByText(/^Last seen driving/)).toBeNull();
    expect(screen.getByText("24.0 mi")).toBeTruthy();
    expect(screen.getByText("30 min")).toBeTruthy();
    expect(screen.getByTestId("graph-end").textContent).toBe(new Date(back).toISOString());
  });
});
