import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { LivePanel } from "./LivePanel";

// A door, lock or window the truck never reported is not shown: not as closed, not as open.
const BASE = {
  at: new Date().toISOString(), vehicle_id: "v1", battery_level_pct: 60, distance_to_empty: 300, odometer_km: 100, gear: "P", drive_mode: "",
  charger_state: "", charger_status: "", charger_power_kw: 0, charge_target_pct: 80, charge_port_state: "", remote_charging_available: "",
  latitude: 0, longitude: 0, speed_kph: 0, heading_deg: 0, altitude_m: 0, cabin_temp_c: 20, outside_temp_c: 0, power_state: "ready",
  locked: false, doors_closed: true, frunk_closed: true, liftgate_closed: true, tailgate_closed: true, tonneau_closed: true,
  window_front_left_closed: "", window_front_right_closed: "", window_rear_left_closed: "", window_rear_right_closed: "",
  cabin_preconditioning_status: "", alarm_sound_status: "", twelve_volt_battery_health: "", wiper_fluid_state: "",
  ota_current_version: "", ota_available_version: "", ota_status: "", ota_install_progress: 0, active_driver_name: "",
  charging_time_estimation_validity: "", charger_derate_status: "", charging_disabled_all: "", time_to_end_mins: 0, trip_target_soc_pct: 0, trip_target_mins_remaining: 0,
  gear_guard_locked: "", pet_mode_status: "", pet_mode_temperature_status: "", cabin_hold_status: "",
  tire_pressure_fl_bar: 0, tire_pressure_fr_bar: 0, tire_pressure_rl_bar: 0, tire_pressure_rr_bar: 0,
};

function show(state: object) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).split("?")[0];
      const body = path === "/api/vehicles" ? [{ id: "v1", vehicle_id: "v1", name: "Truck", model: "R1T", images: [] }] : path === "/api/state/v1" ? state : null;
      return { ok: body != null, status: body != null ? 200 : 404, headers: { get: () => "application/json" }, text: async () => JSON.stringify(body), json: async () => body } as unknown as Response;
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <LivePanel />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Live: closures the truck never reported", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows no Closures or Windows group when nothing was reported", async () => {
    show({ ...BASE, closures_unreported: ["locked", "doors", "frunk", "liftgate", "tailgate", "tonneau"] });
    await screen.findByText("Climate");
    for (const label of ["Closures", "Windows", "Locked", "Frunk", "Tailgate"]) expect(screen.queryByText(label)).toBeNull();
  });

  it("shows only what was reported", async () => {
    show({ ...BASE, frunk_closed: false, window_front_left_closed: "open", closures_unreported: ["locked", "doors", "liftgate", "tailgate", "tonneau"] });
    await screen.findByText("Frunk");
    for (const label of ["Locked", "Doors", "Liftgate", "Tailgate", "Tonneau", "FR", "RL", "RR"]) {
      // The tire group has its own FL..RR: only the Windows group's are counted.
      const windows = screen.getByText("Windows").parentElement as HTMLElement;
      expect(windows.textContent).not.toContain(label);
      if (label.length > 2) expect(screen.queryByText(label)).toBeNull();
    }
    expect(screen.getByText("Windows").parentElement?.textContent).toContain("FL");
  });
});

describe("Live: preconditioning the truck did not report", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("is not shown as off", async () => {
    for (const word of ["undefined", "unknown"]) {
      show({ ...BASE, cabin_preconditioning_status: word });
      const climate = (await screen.findByText("Climate")).parentElement as HTMLElement;
      expect(climate.textContent).toContain("Precondition—");
      cleanup();
    }
    show({ ...BASE, cabin_preconditioning_status: "not_preconditioning" });
    expect(((await screen.findByText("Climate")).parentElement as HTMLElement).textContent).toContain("Preconditionoff");
  });
});
