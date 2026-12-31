import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ClosureNote, EnergySplit, cellsText, chargerWarning, closureLine } from "./LiveFacts";
import type { LiveSession, VehicleState } from "../lib/api";

const closed = {
  locked: true, doors_closed: true, frunk_closed: true, liftgate_closed: true, tailgate_closed: true, tonneau_closed: true,
  window_front_left_closed: "closed", window_front_right_closed: "closed", window_rear_left_closed: "closed", window_rear_right_closed: "closed",
  closures_complete: true, charger_status: "chrgr_sts_not_connected", charger_derate_status: "", pack_temp_min_c: 0, pack_temp_max_c: 0,
} as unknown as VehicleState;
const state = (over: Partial<VehicleState>) => ({ ...closed, ...over }) as VehicleState;

describe("closureLine", () => {
  it("says all closed and locked only when everything was reported", () => {
    expect(closureLine(state({}))).toBe("All closed and locked");
    expect(closureLine(state({ closures_complete: false }))).toBeNull();
    expect(closureLine(state({ window_rear_left_closed: "" }))).toBeNull();
  });
  it("names only what is known open", () => {
    expect(closureLine(state({ frunk_closed: false, locked: false, closures_complete: false }))).toBe("Open: frunk · Unlocked");
    expect(closureLine(state({ window_front_left_closed: "open" }))).toBe("Open: front left window");
    expect(closureLine(state({ locked: false, doors_closed: false, closures_unreported: ["locked", "doors"], closures_complete: false }))).toBeNull();
  });
});

describe("the Live page's extra facts", () => {
  const session = { active: true, pack_kwh: 12, thermal_kwh: 0.8, outlets_kwh: 0, system_kwh: 0.2 } as LiveSession;
  it("says where the energy went only when enough of it missed the battery", () => {
    render(<EnergySplit session={session} />);
    expect(screen.getByTestId("live-energy-split").textContent).toBe("Where the energy wentBattery 12.0Heat/cool 0.8Other 0.2 kWh");
    const small = render(<EnergySplit session={{ ...session, thermal_kwh: 0.3, system_kwh: 0.2 }} />);
    expect(small.container.innerHTML).toBe("");
  });
  it("gives the cell range only when the cells differ", () => {
    expect(cellsText(state({ pack_temp_min_c: 24, pack_temp_max_c: 28 }), "f")).toBe("cells 75 to 82°F");
    expect(cellsText(state({ pack_temp_min_c: 24, pack_temp_max_c: 24 }), "f")).toBeNull();
    expect(cellsText(state({}), "f")).toBeNull();
  });
  it("warns of a slow or faulty charger, never while driving", () => {
    expect(chargerWarning("charging", state({ charger_derate_status: "active" }))?.id).toBe("live-charger-slow");
    expect(chargerWarning("parked", state({ charger_derate_status: "active" }))).toBeNull();
    expect(chargerWarning("parked", state({ charger_status: "chrgr_sts_fault" }))?.id).toBe("live-charger-fault");
    expect(chargerWarning("driving", state({ charger_status: "chrgr_sts_fault" }))).toBeNull();
    expect(chargerWarning("charging", state({}))).toBeNull();
  });
  it("makes anything open stand out", () => {
    const shut = render(<ClosureNote state={state({})} />);
    expect(shut.container.firstElementChild?.className).not.toContain("amber");
    const open = render(<ClosureNote state={state({ locked: false, closures_complete: false })} />);
    expect(open.container.firstElementChild?.className).toContain("amber");
  });
});
