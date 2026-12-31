import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, type Vehicle, type VehicleState } from "../lib/api";
import { LiveStillView } from "./LiveStill";

const vehicle = { id: "v", model: "R1S" } as Vehicle;
const silent = {
  at: "2026-01-01T00:00:00Z", charger_state: "", charger_status: "", charge_port_state: "", charger_power_kw: 0, charge_target_pct: 0,
  remote_charging_available: "", charging_disabled_all: "", charger_derate_status: "", charging_time_estimation_validity: "", time_to_end_mins: 0, trip_target_soc_pct: 0,
  closures_unreported: ["locked", "doors", "frunk", "liftgate", "tailgate", "tonneau"], locked: false, doors_closed: true, frunk_closed: true, liftgate_closed: true, tailgate_closed: true, tonneau_closed: true,
  window_front_left_closed: "", window_front_right_closed: "", window_rear_left_closed: "", window_rear_right_closed: "", gear_guard_locked: "", alarm_sound_status: "",
  pack_temp_avg_c: 0, pack_temp_min_c: 0, pack_temp_max_c: 0, cabin_temp_c: 0, outside_temp_c: 0, cabin_preconditioning_status: "", pet_mode_status: "", cabin_hold_status: "",
  tire_pressure_fl_bar: 0, tire_pressure_fr_bar: 0, tire_pressure_rl_bar: 0, tire_pressure_rr_bar: 0, odometer_km: 0, twelve_volt_battery_health: "", wiper_fluid_state: "",
  ota_current_version: "", ota_available_version: "", ota_status: "", ota_install_progress: 0, power_state: "", gear: "", drive_mode: "", heading_deg: 0, altitude_m: 0, active_driver_name: "",
} as unknown as VehicleState;

function show(over: Partial<VehicleState>, charging: ReactNode = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveStillView vehicle={vehicle} state={{ ...silent, ...over } as VehicleState} charging={charging} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(backend, "drives").mockResolvedValue([]);
  vi.spyOn(backend, "charges").mockResolvedValue([]);
});

afterEach(cleanup);

describe("the Live page while parked", () => {
  it("has no row, picture or card for what the truck does not report", () => {
    show({});
    for (const id of ["live-truck-view", "live-tires", "live-charging-card", "live-truck-card", "live-problems"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(document.body.textContent).not.toContain("—");
  });

  it("marks what is open on the truck and names it, with the tires under the wheels", () => {
    show({ closures_unreported: [], frunk_closed: false, locked: false, window_front_left_closed: "open", twelve_volt_battery_health: "NORMAL_OPERATION", odometer_km: 16_093.44, tire_pressure_fl_bar: 2.9 });
    expect(screen.getByTestId("live-problems").textContent).toBe("Open: frunk, a window · Unlocked");
    expect(screen.getByTestId("live-open-names").textContent).toBe("Front left windowFrunk");
    expect(screen.getByTestId("live-open-front-window")).toBeTruthy();
    expect(screen.getByTestId("live-open-frunk")).toBeTruthy();
    expect(screen.queryByTestId("live-open-front-door")).toBeNull();
    expect(screen.queryByTestId("live-closures")).toBeNull();
    expect(screen.getByTestId("live-truck-card").textContent).toContain("Odometer10,000 mi");
    expect(screen.getByTestId("live-truck-card").textContent).toContain("12V batteryNormal");
    expect(screen.getByTestId("live-tires").textContent).toBe("Front tires, psiL 42");
  });

  it("names the open door and says one line when everything is shut", () => {
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 12 });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Rear left door");
    cleanup();
    show({ closures_unreported: [], locked: true, closures_complete: true, window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(screen.getByTestId("live-closures").textContent).toBe("All closed and locked");
    expect(screen.queryByTestId("live-open-names")).toBeNull();
    expect(screen.queryByTestId("live-problems")).toBeNull();
  });

  it("gives a door and a window of one row one name", () => {
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 10, window_front_left_closed: "open" });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Front left door, window");
    cleanup();
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 12, window_rear_right_closed: "open" });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Rear left door, rear right window");
  });

  it("turns the truck round only when what is open is all on the left", () => {
    const open = { closures_unreported: [], locked: true, doors_closed: false };
    show({ ...open, closures_open: 1 << 12 });
    expect(screen.getByTestId("live-left-side")).toBeTruthy();
    cleanup();
    show({ ...open, closures_open: (1 << 12) | (1 << 13) });
    expect(screen.queryByTestId("live-left-side")).toBeNull();
    cleanup();
    show({ closures_unreported: [], locked: true, frunk_closed: false });
    expect(screen.queryByTestId("live-left-side")).toBeNull();
  });

  it("names only the rear parts the model has, and marks an R1S tailgate", () => {
    show({ closures_unreported: [], locked: true, tailgate_closed: false, tonneau_closed: false });
    expect(screen.getByTestId("live-problems").textContent).toBe("Open: tailgate");
    expect(screen.getByTestId("live-open-names").textContent).toBe("Tailgate");
    cleanup();
    show({ closures_unreported: [], locked: true, window_front_left_closed: "ajar", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate, tailgate closed · Locked");
  });

  it("says all closed on an R1S whatever it sends for a tonneau", () => {
    show({ closures_unreported: [], locked: true, closures_complete: true, tonneau_closed: false, window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(screen.getByTestId("live-closures").textContent).toBe("All closed and locked");
    expect(screen.queryByTestId("live-problems")).toBeNull();
  });

  it("keeps the frunk's name clear of the charging bolt", () => {
    show({ closures_unreported: [], locked: true, frunk_closed: false }, <p>session</p>);
    const name = screen.getByTestId("live-open-names").querySelector("text")!;
    // The bolt ends at 312 of the drawing's 400 units; a character of the name is about 6.5 wide.
    expect(Number(name.getAttribute("x")) - ("Frunk".length * 6.5) / 2).toBeGreaterThan(312);
  });

  it("reads only the known words as on, and warns only on known bad ones", () => {
    show({ pet_mode_status: "faulty", cabin_hold_status: "unavailable", gear_guard_locked: "disengaged", alarm_sound_status: "faulty", twelve_volt_battery_health: "good", wiper_fluid_state: "ok", cabin_temp_c: 20 });
    expect(screen.queryByTestId("live-problems")).toBeNull();
    for (const word of ["Pet Comfort", "Cabin hold", "Gear Guard"]) expect(document.body.textContent).not.toContain(word);
    cleanup();
    show({ pet_mode_status: "on", gear_guard_locked: "locked", twelve_volt_battery_health: "LOW_BATTERY", wiper_fluid_state: "low", alarm_sound_status: "true" });
    expect(screen.getByTestId("live-problems").textContent).toBe("12V battery: lowWiper fluid: lowAlarm on");
    expect(document.body.textContent).toContain("Pet ComfortOn");
    expect(document.body.textContent).toContain("Gear GuardArmed");
  });

  it("names a tire Rivian flags that sends no pressure", () => {
    show({ tire_pressure_status_rr: "warning_puncture" } as Partial<VehicleState>);
    expect(screen.getByTestId("live-problems").textContent).toBe("Rear right tire low");
    expect(screen.queryByTestId("live-tires")).toBeNull();
  });

  it("does not repeat the limit, the plug or the charger while charging", () => {
    const over = { charge_target_pct: 80, charger_status: "chrgr_sts_connected_charging", charger_power_kw: 11, pack_temp_avg_c: 27 };
    show(over, <div>session</div>);
    const card = screen.getByTestId("live-charging-card").textContent;
    expect(card).toContain("Battery temperature");
    for (const word of ["Charge limit", "Plug", "Charger"]) expect(card).not.toContain(word);
    cleanup();
    show(over);
    for (const word of ["Charge limit", "Plug", "Charger"]) expect(screen.getByTestId("live-charging-card").textContent).toContain(word);
  });

  it("says only what was reported when something was not, and gives the plug as a plain row", () => {
    show({ closures_unreported: ["tailgate", "tonneau"], locked: true, charger_status: "chrgr_sts_not_connected", power_state: "ready" });
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate closed · Locked");
    expect(screen.getByTestId("live-charging-card").textContent).toContain("PlugNot connected");
    expect(screen.getByTestId("live-truck-card").textContent).toContain("PowerAwake");
  });
});
