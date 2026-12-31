import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backend, type Vehicle, type VehicleState } from "../lib/api";
import { LiveStillView } from "./LiveStill";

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
    expect(screen.getByTestId("live-open-names").textContent).toBe("FrunkFront left window");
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

  it("gives plain rows and no drawing when there is no side picture or it does not load", () => {
    const over = { closures_unreported: [], locked: true, frunk_closed: false, tire_pressure_fl_bar: 2.9 };
    for (const truck of [{ images: undefined }, { images: images.filter((i) => i.placement !== "side") }]) {
      show(over, null, truck);
      expect(screen.getByTestId("live-truck-rows").textContent).toBe("Front tires, psiL 42FrunkOpen");
      for (const id of ["live-truck-view", "live-truck-picture"]) expect(screen.queryByTestId(id)).toBeNull();
      cleanup();
    }
    show(over);
    fireEvent.error(screen.getByTestId("live-truck-picture"));
    expect(screen.getByTestId("live-truck-rows").textContent).toContain("FrunkOpen");
    expect(screen.queryByTestId("live-truck-view")).toBeNull();
  });

  it("only names the parts of a model whose picture was not measured", () => {
    show({ closures_unreported: [], locked: true, frunk_closed: false, tonneau_closed: false, tire_pressure_fl_bar: 2.9 }, <p>session</p>, { model: "R1T" });
    // Its tire figures are a row under the picture, not set by where its wheels might be.
    expect(screen.getByTestId("live-tires").textContent).toBe("Front tires, psiL 42");
    expect(screen.getByTestId("live-tires").querySelector("[style]")).toBeNull();
    expect(screen.getByTestId("live-open-names").textContent).toBe("FrunkTonneau");
    for (const id of ["live-open-frunk", "live-open-tonneau", "live-charge-port"]) expect(screen.queryByTestId(id)).toBeNull();
  });

  it("lists what is known to be closed when the tailgate is never reported, locked or not", () => {
    const shut = { closures_unreported: ["tailgate"], window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" };
    show({ ...shut, locked: true });
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate, windows closed · Locked");
    cleanup();
    show({ ...shut, locked: false });
    expect(screen.getByTestId("live-problems").textContent).toBe("Unlocked");
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate, windows closed");
    cleanup();
    // A tailgate that is reported open still shows.
    show({ ...shut, closures_unreported: [], locked: false, tailgate_closed: false });
    expect(screen.getByTestId("live-open-names").textContent).toBe("Tailgate");
    expect(screen.queryByTestId("live-closures")).toBeNull();
  });

  it("puts a small sign at the charge port while charging, and no bolt over the truck", () => {
    show({ closures_unreported: [], locked: true }, <p>session</p>);
    expect(screen.getByTestId("live-charge-port")).toBeTruthy();
    cleanup();
    show({ closures_unreported: [], locked: true });
    expect(screen.queryByTestId("live-charge-port")).toBeNull();
  });

  it("names only the rear parts the model has, and marks an R1S tailgate", () => {
    show({ closures_unreported: [], locked: true, tailgate_closed: false, tonneau_closed: false });
    expect(screen.getByTestId("live-problems").textContent).toBe("Open: tailgate");
    expect(screen.getByTestId("live-open-names").textContent).toBe("Tailgate");
    expect(screen.getByTestId("live-open-tailgate")).toBeTruthy();
    cleanup();
    show({ closures_unreported: [], locked: true, window_front_left_closed: "ajar", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate, tailgate closed · Locked");
  });

  it("says all closed on an R1S whatever it sends for a tonneau", () => {
    show({ closures_unreported: [], locked: true, closures_complete: true, tonneau_closed: false, window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed" });
    expect(screen.getByTestId("live-closures").textContent).toBe("All closed and locked");
    expect(screen.queryByTestId("live-problems")).toBeNull();
  });

  it("reads only the known words as on, and warns only on known bad ones", () => {
    show({ pet_mode_status: "faulty", cabin_hold_status: "unavailable", gear_guard_locked: "disengaged", alarm_sound_status: "faulty", twelve_volt_battery_health: "good", wiper_fluid_state: "ok", cabin_temp_c: 20 });
    expect(screen.queryByTestId("live-problems")).toBeNull();
    for (const word of ["Pet Comfort", "Cabin hold", "Gear Guard"]) expect(document.body.textContent).not.toContain(word);
    cleanup();
    show({ pet_mode_status: "on", gear_guard_locked: "locked", twelve_volt_battery_health: "LOW_BATTERY", wiper_fluid_state: "low", alarm_sound_status: "true" });
    expect(screen.getByTestId("live-problems").textContent).toBe("12V battery: lowWiper fluid: lowAlarm sounding");
    expect(document.body.textContent).toContain("Pet ComfortOn");
    expect(document.body.textContent).toContain("Gear GuardArmed");
  });

  it("says the alarm is off or sounding, and nothing about a word it does not know", () => {
    show({ alarm_sound_status: "false" });
    expect(screen.getByTestId("live-truck-card").textContent).toContain("AlarmOff");
    cleanup();
    show({ alarm_sound_status: "true" });
    expect(screen.getByTestId("live-truck-card").textContent).toContain("AlarmSounding");
    cleanup();
    show({ alarm_sound_status: "faulty", cabin_temp_c: 20 });
    expect(document.body.textContent).not.toContain("Alarm");
  });

  it("has no Remote charging row: it says only whether a start could be sent this moment, and Rivolt sends none", () => {
    show({ remote_charging_available: "true", cabin_temp_c: 20 });
    expect(document.body.textContent).not.toContain("Remote charging");
  });

  it("names a tire Rivian flags that sends no pressure", () => {
    show({ tire_pressure_status_rr: "warning_puncture" } as Partial<VehicleState>);
    expect(screen.getByTestId("live-problems").textContent).toBe("Rear right tire low");
    expect(screen.queryByTestId("live-tires")).toBeNull();
  });

  it("does not repeat the limit, the plug or the charger while charging", () => {
    const over = { charge_target_pct: 80, charger_status: "chrgr_sts_connected_charging", charger_power_kw: 11, pack_temp_avg_c: 27 };
    show(over, <div>session</div>);
    // The Now card has the battery's temperature while it charges.
    for (const word of ["Battery temperature", "Charge limit", "Plug", "Charger"]) expect(document.body.textContent).not.toContain(word);
    cleanup();
    show(over);
    for (const word of ["Charge limit", "Plug", "Charger"]) expect(screen.getByTestId("live-charging-card").textContent).toContain(word);
  });

  it("says only what was reported when something was not, and gives the plug as a plain row", () => {
    show({ closures_unreported: ["tailgate", "tonneau"], locked: true, charger_status: "chrgr_sts_not_connected", power_state: "ready" });
    expect(screen.getByTestId("live-closures").textContent).toBe("Doors, frunk, liftgate closed · Locked");
    expect(screen.getByTestId("live-charging-card").textContent).toContain("PlugNot connected");
    // Awake or asleep is the header's one word, not a row.
    expect(screen.queryByTestId("live-truck-card")).toBeNull();
  });

  // jsdom has no layout: this pins the column the truck sits in; the pictures show the two layouts.
  it("puts the truck in the side column while charging, under the Truck card on a wide screen", () => {
    show({ closures_unreported: [], locked: true, odometer_km: 100, pack_temp_avg_c: 27 }, <p>session</p>);
    const side = screen.getByTestId("live-side");
    const picture = screen.getByTestId("live-truck-view");
    expect(side.contains(picture)).toBe(true);
    expect(side.contains(screen.getByText("session"))).toBe(false);
    // One column on a phone: battery, truck, then the rest. Wide: the truck last.
    expect(picture.closest("[class*=order-]")?.className).toContain("order-3");
    expect(picture.closest("[class*=order-]")?.className).toContain("lg:order-5");
  });

  it("has no charger row with nothing plugged in, and no charge port row while charging", () => {
    const card = () => screen.getByTestId("live-charging-card").textContent;
    const over = { charger_state: "charging_ready", charge_port_state: "open", pack_temp_avg_c: 27 };
    show({ ...over, charger_status: "chrgr_sts_not_connected" });
    expect(card()).not.toContain("Charger");
    cleanup();
    // No word on the plug is not "unplugged".
    show({ ...over, charger_status: "" });
    expect(card()).toContain("Charger");
    expect(card()).toContain("Charge port");
    cleanup();
    show({ ...over, charger_status: "chrgr_sts_connected_charging" }, <p>session</p>);
    expect(document.body.textContent).not.toContain("Charge port");
  });

  it("leaves the cabin and the air outside to the Now card", () => {
    show({ cabin_temp_c: 21, outside_temp_c: 12, pack_temp_avg_c: 27 });
    const card = screen.getByTestId("live-charging-card").textContent;
    expect(card).toContain("Battery temperature");
    for (const word of ["Cabin", "Outside"]) expect(document.body.textContent).not.toContain(word);
  });
});
