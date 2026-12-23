import { describe, expect, it } from "vitest";
import type { Charge } from "../lib/api";
import { chargeCostHint, chargeCostLabel, computeSessionInsights, isFreeCharge, receiptHint } from "./ChargeDetailPage";

const base = { Cost: 0 } as Charge;

describe("isFreeCharge", () => {
  it("is Free only for an explicit user price of zero", () => {
    expect(isFreeCharge({ ...base, CostSource: "user" })).toBe(true);
    expect(isFreeCharge({ ...base })).toBe(false); // unpriced, not free
    expect(isFreeCharge({ ...base, CostSource: "user", Cost: 4 })).toBe(false);
    expect(isFreeCharge({ ...base, CostSource: "home_rate" })).toBe(false);
  });
});

describe("the charge page's cost figures", () => {
  const priced = { ...base, Cost: 20, Currency: "USD", PricePerKWh: 0.5, EnergyAddedKWh: 40, MilesAdded: 100, StartedAt: "2026-10-02T00:00:00Z", EndedAt: "2026-10-02T00:30:00Z" } as Charge;
  it("marks the cost, per-mile and per-kWh of both kinds of network price as estimates", () => {
    for (const src of ["network_estimate", "observed_estimate"] as const) {
      const c = { ...priced, cost_source_effective: src };
      expect(chargeCostLabel(c)).toBe("~$20.00");
      expect(computeSessionInsights(c, [])).toMatchObject({ costPerMile: "~0.200 USD/mi", costPerKWh: "~0.500 USD/kWh" });
    }
  });
  it("leaves a billed price plain", () => {
    const c = { ...priced, cost_source_effective: "rivian" as const };
    expect(chargeCostLabel(c)).toBe("$20.00");
    expect(computeSessionInsights(c, [])).toMatchObject({ costPerMile: "0.200 USD/mi", costPerKWh: "0.500 USD/kWh" });
  });
});

describe("receiptHint", () => {
  it("marks the receipt's total when a session in it is an estimate", () => {
    const hint = (src: string) => receiptHint(30, [{ cost_source: "rivian" }, { cost_source: src }], "USD");
    expect(hint("network_estimate")).toContain("Part of a ~$30.00 receipt with 2 sessions");
    expect(hint("observed_estimate")).toContain("Part of a ~$30.00 receipt");
    expect(hint("user")).toContain("Part of a $30.00 receipt");
  });
});

describe("chargeCostHint", () => {
  const billed = { ...base, Cost: 29, Currency: "USD", PricePerKWh: 0.967, EnergyAddedKWh: 30, cost_source_effective: "rivian" } as Charge;
  it("says a Rivian-billed cost was billed by Rivian, with its rate", () => {
    expect(chargeCostHint(billed)).toBe("billed by Rivian · at 0.967 USD/kWh");
  });
  it("says only the source when there is no rate", () => {
    expect(chargeCostHint({ ...billed, PricePerKWh: 0, EnergyAddedKWh: 0 })).toBe("billed by Rivian");
  });
  it("leaves other priced charges as they were", () => {
    expect(chargeCostHint({ ...billed, cost_source_effective: "home_rate" })).toBe("at 0.967 USD/kWh");
    expect(chargeCostHint({ ...billed, cost_source_effective: "user" })).toBe("at 0.967 USD/kWh");
  });
  it("on an open charge, doesn't point at the pricing form it can't use yet", () => {
    const unknown = { ...base, cost_source_effective: "unknown" } as Charge;
    expect(chargeCostHint(unknown)).toBe("price unknown · add it below");
    expect(chargeCostHint(unknown, false, true)).toBe("price it once the charge ends");
    expect(chargeCostHint(unknown, true, true)).toBe("price unknown"); // the read-only demo has no form either way
  });
});
