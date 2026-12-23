import { describe, expect, it } from "vitest";
import type { Charge } from "../lib/api";
import { summarize } from "./ChargesPage";

const c = (p: Partial<Charge>) => ({ ID: "x", StartedAt: "2026-10-02T00:00:00Z", EndedAt: "2026-10-02T00:30:00Z", EnergyAddedKWh: 40, Cost: 20, Currency: "USD", ...p }) as Charge;

describe("Charges total", () => {
  it("is an estimate as soon as one charge in it is", () => {
    const billed = c({ cost_source_effective: "rivian" });
    expect(summarize([billed, billed])).toMatchObject({ cost: 40, estimated: false });
    expect(summarize([billed, c({ cost_source_effective: "network_estimate" })])).toMatchObject({ cost: 40, estimated: true });
    expect(summarize([c({ cost_source_effective: "observed_estimate" }), billed])).toMatchObject({ cost: 40, estimated: true });
    expect(summarize([billed, c({ Cost: 0, estimated_cost: 3 })])).toMatchObject({ cost: 23, estimated: true });
  });
});
