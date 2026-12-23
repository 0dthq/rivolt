import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Charge } from "../lib/api";
import { ChargeTable } from "./ActivityTables";

afterEach(cleanup);

const costCell = (p: Partial<Charge>) => {
  const charge = { ID: "x", StartedAt: "2026-10-02T00:00:00Z", EndedAt: "2026-10-02T00:30:00Z", FinalState: "charging_complete", EnergyAddedKWh: 40, MaxPowerKW: 150, Cost: 20, Currency: "USD", ...p } as Charge;
  const { container } = render(<MemoryRouter><ChargeTable charges={[charge]} labelByID={new Map()} /></MemoryRouter>);
  const text = container.querySelector('tbody [data-col="cost"]')?.textContent;
  cleanup();
  return text;
};

describe("ChargeTable cost", () => {
  it("marks both kinds of network price as an estimate, and leaves a billed or entered price plain", () => {
    expect(costCell({ cost_source_effective: "network_estimate" })).toBe("~$20.00");
    expect(costCell({ cost_source_effective: "observed_estimate" })).toBe("~$20.00");
    expect(costCell({ cost_source_effective: "rivian" })).toBe("$20.00");
    expect(costCell({ cost_source_effective: "user" })).toBe("$20.00");
  });
});
