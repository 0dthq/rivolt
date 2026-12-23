import { describe, expect, it } from "vitest";
import type { Charge } from "./api";
import { hasEstimatedPart, isCostEstimated, isEstimatedSource } from "./estimatedCost";

const c = (p: Partial<Charge>): Charge => ({ ID: "x", Cost: 20, ...p }) as Charge;

describe("isCostEstimated", () => {
  it("knows both kinds of network price, by the server's classification and by the stored source", () => {
    for (const src of ["network_estimate", "observed_estimate"] as const) {
      expect(isEstimatedSource(src)).toBe(true);
      expect(isCostEstimated(c({ cost_source_effective: src }))).toBe(true);
      expect(isCostEstimated(c({ CostSource: src }))).toBe(true);
    }
  });
  it("lets the server's classification win over the stored source", () => {
    expect(isCostEstimated(c({ CostSource: "observed_estimate", cost_source_effective: "rivian" }))).toBe(false);
  });
  it("counts an estimated energy figure and the home-rate fallback", () => {
    expect(isCostEstimated(c({ cost_source_effective: "rivian", EnergyEstimated: true }))).toBe(true);
    expect(isCostEstimated(c({ Cost: 0, estimated_cost: 3 }))).toBe(true);
  });
  it("leaves billed, entered, home-rate and missing costs plain", () => {
    for (const src of ["rivian", "user", "home_rate"] as const) expect(isCostEstimated(c({ cost_source_effective: src }))).toBe(false);
    // Only which source it was is worked out here (a legacy row), not the price.
    expect(isCostEstimated(c({ cost_source_effective: "rivian", cost_source_derived: true }))).toBe(false);
    expect(isCostEstimated(c({}))).toBe(false);
    expect(isCostEstimated(c({ Cost: 0 }))).toBe(false);
  });
});

describe("hasEstimatedPart", () => {
  it("is true when any part of a total by source is an estimate", () => {
    expect(hasEstimatedPart({ rivian: 20, network_estimate: 5 })).toBe(true);
    expect(hasEstimatedPart({ rivian: 20, observed_estimate: 5 })).toBe(true);
    expect(hasEstimatedPart({ rivian: 20, network_estimate: 0, observed_estimate: 0 })).toBe(false);
    expect(hasEstimatedPart(undefined)).toBe(false);
  });
});
