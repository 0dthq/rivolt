import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, type Vehicle, type VehicleState } from "../lib/api";
import { LiveStillView } from "./LiveStill";
import { StatusCard } from "./LiveStatus";

const images = ["side", "three-quarter"].flatMap((placement) => ["dark", "light"].map((design) => ({ url: `https://pictures.invalid/${placement}_${design}.webp`, placement, design, size: "large" })));
const vehicle = { id: "v", model: "R1S", images } as Vehicle;
const silent = {
  at: "2026-01-01T00:00:00Z", charger_state: "", charger_status: "", charge_port_state: "", charger_power_kw: 0, charge_target_pct: 0,
  remote_charging_available: "", charging_disabled_all: "", charger_derate_status: "", charging_time_estimation_validity: "", time_to_end_mins: 0, trip_target_soc_pct: 0,
  closures_unreported: ["locked", "doors", "frunk", "liftgate", "tailgate", "tonneau"], locked: false, doors_closed: true, frunk_closed: true, liftgate_closed: true, tailgate_closed: true, tonneau_closed: true,
  window_front_left_closed: "", window_front_right_closed: "", window_rear_left_closed: "", window_rear_right_closed: "", gear_guard_locked: "", alarm_sound_status: "",
  pack_temp_avg_c: 0, pack_temp_min_c: 0, pack_temp_max_c: 0, cabin_temp_c: 0, outside_temp_c: 0, cabin_preconditioning_status: "", pet_mode_status: "", cabin_hold_status: "",
  tire_pressure_fl_bar: 0, tire_pressure_fr_bar: 0, tire_pressure_rl_bar: 0, tire_pressure_rr_bar: 0, odometer_km: 0, twelve_volt_battery_health: "", wiper_fluid_state: "",
  ota_current_version: "", ota_available_version: "", ota_status: "", ota_install_progress: 0, power_state: "", gear: "", drive_mode: "", heading_deg: 0, altitude_m: 0, active_driver_name: "",
} as unknown as VehicleState;

function show(over: Partial<VehicleState>, charging: ReactNode = null, truck: Partial<Vehicle> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveStillView vehicle={{ ...vehicle, ...truck }} state={{ ...silent, ...over } as VehicleState} charging={charging} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// The charging page's lights and picture, which the session draws under its gauges.
function showCharging(over: Partial<VehicleState>, truck: Partial<Vehicle> = {}) {
  render(<StatusCard vehicle={{ ...vehicle, ...truck }} state={{ ...silent, ...over } as VehicleState} charging />);
}

const light = (name: string) => [...screen.getByTestId("live-lights").children].find((li) => li.querySelector(".block")?.textContent === name)?.textContent;

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(backend, "drives").mockResolvedValue([]);
  vi.spyOn(backend, "charges").mockResolvedValue([]);
});

afterEach(cleanup);

describe("the Live page while parked", () => {
  it("has no tile, light or row for what the truck does not report", () => {
    show({});
    for (const id of ["live-truck-view", "live-tires", "live-lights", "live-truck-card", "live-problems", "live-gauges"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(document.body.textContent).not.toContain("—");
  });

  it("marks what is open on the truck and says it in the lights, with the tires in their own card", () => {
    show({ closures_unreported: [], frunk_closed: false, locked: false, window_front_left_closed: "open", twelve_volt_battery_health: "NORMAL_OPERATION", odometer_km: 16_093.44, tire_pressure_fl_bar: 2.9 });
    expect(light("Frunk")).toBe("FrunkOpen");
    expect(light("Windows")).toBe("WindowsOpen");
    expect(light("Locks")).toBe("LocksUnlocked");
    expect(light("12V battery")).toBe("12V batteryNormal");
    expect(screen.getByTestId("live-open-names").textContent).toBe("FrunkFront left window");
    expect(screen.getByTestId("live-open-front-window")).toBeTruthy();
    expect(screen.getByTestId("live-open-frunk")).toBeTruthy();
    expect(screen.queryByTestId("live-open-front-door")).toBeNull();
    expect(screen.getByTestId("live-truck-card").textContent).toContain("Odometer10,000 mi");
    expect(screen.getByTestId("live-tires").textContent).toBe("Tire pressure42psiFront left");
  });

  it("names the open door, and lights each part that is shut", () => {
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 12 });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Rear left door");
    expect(light("Doors")).toBe("DoorsRear left door open");
    cleanup();
    show({ closures_unreported: [], locked: true, window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    for (const name of ["Doors", "Frunk", "Liftgate", "Tailgate", "Windows"]) expect(light(name)).toBe(`${name}Closed`);
    expect(light("Locks")).toBe("LocksLocked");
    expect(screen.queryByTestId("live-truck-view")).not.toBeNull();
  });

  it("lights the hatches the truck reports, by model: no liftgate on an R1T, no tailgate from a truck that sends none", () => {
    showCharging({ closures_unreported: [] }, { model: "R1T" });
    expect([light("Tailgate"), light("Liftgate"), light("Tonneau")]).toEqual(["TailgateClosed", undefined, "TonneauClosed"]);
    cleanup();
    showCharging({ closures_unreported: ["tailgate", "tonneau"] }, { model: "R2" });
    expect([light("Tailgate"), light("Liftgate"), light("Tonneau")]).toEqual([undefined, "LiftgateClosed", undefined]);
  });

  it("puts the battery's temperature on one range, with the unit said once", () => {
    show({ pack_temp_avg_c: 20, pack_temp_min_c: 17, pack_temp_max_c: 28 });
    expect(screen.getByTestId("gauge-battery-temp").textContent).toMatch(/-4 to 140°F|-20 to 60°C/);
    expect(screen.getByTestId("gauge-battery-temp").textContent).toMatch(/cells \d+ to \d+°[CF]/);
  });

  it("still says how old a sleeping truck's figures are when it sends no battery temperature", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <LiveStillView vehicle={vehicle} state={silent} charging={null} asleep />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("live-gauges").textContent).toContain("while the truck sleeps");
    expect(screen.queryByTestId("gauge-battery-temp")).toBeNull();
  });

  it("marks an open door and a low tire in amber, each with its word", () => {
    show({ closures_unreported: [], doors_closed: false, closures_open: 1 << 12, tire_pressure_fl_bar: 2.0, tire_pressure_fr_bar: 2.9 } as Partial<VehicleState>);
    const word = screen.getByText("Rear left door open");
    expect(word.className).toContain("text-amber-300");
    expect(screen.getByTestId("live-tire-fl").textContent).toBe("29psiFront left · Low");
    expect(screen.getByText("· Low", { exact: false, selector: "span" }).className).toContain("text-amber-300");
  });

  it("gives a door and a window of one row one name", () => {
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 10, window_front_left_closed: "open" });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Front left door, window");
    cleanup();
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 12, window_rear_right_closed: "open" });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Rear left door, rear right window");
  });

  it("draws on the owner's own side picture, in the page's theme, and names a right door without turning it round", () => {
    show({ closures_unreported: [], locked: true, doors_closed: false, closures_open: 1 << 11 });
    const picture = screen.getByTestId("live-truck-picture");
    expect(picture.getAttribute("src")).toBe("https://pictures.invalid/side_dark.webp");
    expect(picture.className).not.toContain("scale-x");
    expect(screen.getByTestId("live-open-names").textContent).toBe("Front right door");
    expect(screen.getByTestId("live-open-front-door")).toBeTruthy();
    cleanup();
    document.documentElement.setAttribute("data-theme", "light");
    show({ closures_unreported: [], locked: true, frunk_closed: false });
    expect(screen.getByTestId("live-truck-picture").getAttribute("src")).toBe("https://pictures.invalid/side_light.webp");
    document.documentElement.removeAttribute("data-theme");
  });

  it("keeps the lights and draws nothing when there is no side picture or it does not load", () => {
    const over = { closures_unreported: [], locked: true, frunk_closed: false };
    for (const truck of [{ images: undefined }, { images: images.filter((i) => i.placement !== "side") }]) {
      show(over, null, truck);
      expect(light("Frunk")).toBe("FrunkOpen");
      for (const id of ["live-truck-view", "live-truck-picture"]) expect(screen.queryByTestId(id)).toBeNull();
      cleanup();
    }
    show(over);
    fireEvent.error(screen.getByTestId("live-truck-picture"));
    expect(light("Frunk")).toBe("FrunkOpen");
    expect(screen.queryByTestId("live-truck-view")).toBeNull();
  });

  it("only names the parts of a model", () => {
    showCharging({ closures_unreported: [], locked: true, frunk_closed: false, tonneau_closed: false }, { model: "R1T" });
    expect(screen.getByTestId("live-open-names").textContent).toBe("FrunkTonneau");
    for (const id of ["live-open-frunk", "live-open-tonneau", "live-charge-port"]) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("has no light for a part the truck never reports", () => {
    show({ closures_unreported: ["tailgate"], locked: false });
    expect(light("Tailgate")).toBeUndefined();
    expect(light("Locks")).toBe("LocksUnlocked");
    cleanup();
    show({ closures_unreported: [], locked: false, tailgate_closed: false });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Tailgate");
    expect(light("Tailgate")).toBe("TailgateOpen");
  });

  it("puts a small sign at the charge port", () => {
    showCharging({ closures_unreported: [], locked: true });
    expect(screen.getByTestId("live-charge-port")).toBeTruthy();
    cleanup();
    show({ closures_unreported: [], locked: true });
    expect(screen.queryByTestId("live-charge-port")).toBeNull();
  });

  it("names only the rear parts", () => {
    show({ closures_unreported: [], locked: true, tailgate_closed: false, tonneau_closed: false });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Tailgate");
    expect(screen.getByTestId("live-open-tailgate")).toBeTruthy();
    expect(light("Tonneau")).toBeUndefined();
    cleanup();
    show({ closures_unreported: [], locked: true, window_front_left_closed: "ajar", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(light("Windows")).toBeUndefined();
  });


  it("reads only the known words as on", () => {
    show({ pet_mode_status: "faulty", cabin_hold_status: "unavailable", gear_guard_locked: "disengaged", alarm_sound_status: "faulty", twelve_volt_battery_health: "good", wiper_fluid_state: "ok", cabin_temp_c: 20 });
    for (const word of ["Pet Comfort", "Cabin hold", "Gear Guard"]) expect(document.body.textContent).not.toContain(word);
    expect(screen.getByTestId("live-lights").querySelector(".bg-amber-400")).toBeNull();
    cleanup();
    show({ pet_mode_status: "on", gear_guard_locked: "locked", twelve_volt_battery_health: "LOW_BATTERY", wiper_fluid_state: "low", alarm_sound_status: "true" });
    expect(screen.getByTestId("live-lights").querySelectorAll(".bg-amber-400")).toHaveLength(3);
    expect(light("Pet Comfort")).toBe("Pet ComfortOn");
    expect(light("Gear Guard")).toBe("Gear GuardArmed");
  });

  it("says the alarm is off or sounding", () => {
    show({ alarm_sound_status: "false" });
    expect(light("Alarm")).toBe("AlarmOff");
    cleanup();
    show({ alarm_sound_status: "true" });
    expect(light("Alarm")).toBe("AlarmSounding");
    cleanup();
    show({ alarm_sound_status: "faulty", cabin_temp_c: 20 });
    expect(document.body.textContent).not.toContain("Alarm");
  });

  it("has no Remote charging row: it says only whether a start could be sent this moment, and Rivolt sends none", () => {
    show({ remote_charging_available: "true", cabin_temp_c: 20 });
    expect(document.body.textContent).not.toContain("Remote charging");
  });

  it("writes preconditioning like the other lights and lights it while it runs", () => {
    show({ closures_unreported: [], cabin_preconditioning_status: "not_preconditioning" } as Partial<VehicleState>);
    expect(screen.getByTestId("live-lights").textContent).toContain("PreconditioningOff");
    cleanup();
    show({ closures_unreported: [], cabin_preconditioning_status: "preconditioning" } as Partial<VehicleState>);
    expect(screen.getByText("On").closest("li")!.innerHTML).toContain("emerald");
  });
  it("holds no room for rings when no tire sent a status", () => {
    show({ tire_pressure_fl_bar: 2.9, tire_pressure_fr_bar: 2.9 } as Partial<VehicleState>);
    expect(screen.getByTestId("live-tires").innerHTML).not.toContain("h-[79px]");
  });
  it("says the truck's own word for a flagged tire", () => {
    show({ tire_pressure_status_rr: "warning_puncture", tire_pressure_fl_bar: 2.9, tire_pressure_rr_bar: 2.9 } as Partial<VehicleState>);
    expect(screen.getByTestId("live-tire-rr").textContent).toBe("42psiRear right · Puncture");
    // No word from the truck is no claim: no ring, no verdict.
    expect(screen.getByTestId("live-tire-fl").textContent).toBe("42psiFront left");
    expect(screen.getByTestId("live-tire-fl").querySelector("svg")).toBeNull();
  });

  it("does not repeat the limit, and leaves the session's figures to the session", () => {
    const over = { charge_target_pct: 80, charger_status: "chrgr_sts_connected_charging", charger_power_kw: 11, pack_temp_avg_c: 27 };
    show(over, <div>session</div>);
    // The session's own gauges say the battery's temperature while it charges.
    for (const word of ["Battery temperature", "Charge limit"]) expect(document.body.textContent).not.toContain(word);
    cleanup();
    show(over);
    expect(light("Plug")).toBe("PlugConnected");
    // The charge limit is the tick on the Now card's ring.
    expect(document.body.textContent).not.toContain("Charge limit");
  });

  it("says only what was reported when something was not", () => {
    show({ closures_unreported: ["tailgate", "tonneau"], locked: true, charger_status: "chrgr_sts_not_connected", power_state: "ready" });
    expect(light("Plug")).toBe("PlugNot connected");
    // Awake or asleep is the header's one word.
    expect(document.body.textContent).not.toMatch(/ready|awake/i);
  });

  it("leads with the session while charging, then the truck's particulars", () => {
    show({ closures_unreported: [], locked: true, odometer_km: 100 }, <p>session</p>);
    const order = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(order(screen.getByText("session"), screen.getByTestId("live-truck-card"))).toBe(true);
  });

  it("has no charge port row while charging", () => {
    show({ charge_port_state: "open" });
    expect(screen.getByTestId("live-truck-card").textContent).toContain("Charge portOpen");
    cleanup();
    show({ charge_port_state: "open", odometer_km: 100 }, <p>session</p>);
    expect(document.body.textContent).not.toContain("Charge port");
  });

  it("leaves the cabin and the air outside to the Now card", () => {
    show({ cabin_temp_c: 21, outside_temp_c: 12, pack_temp_avg_c: 27 });
    expect(screen.getByTestId("gauge-battery-temp").textContent).toContain("Battery temperature");
    for (const word of ["Cabin", "Outside"]) expect(document.body.textContent).not.toContain(word);
  });
});
