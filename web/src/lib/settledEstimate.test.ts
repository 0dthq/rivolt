import { describe, expect, it } from "vitest";
import { grammarFor } from "./ledger";
import { chargeCostLine } from "./activityFeed";
import { chargeCostHint } from "../pages/ChargeDetailPage";
import type { Charge } from "./api";

// Once the price is settled, "est." goes on Money, Activity and the charge page alike.
describe("a settled network price is no longer an estimate", () => {
  const mixed = (state: "confirmed" | "estimated") => ({
    cost: 30, cost_source: "mixed" as const, flags: [],
    sessions: [
      { cost_source: "user" as const, flags: [], network_state: "confirmed" as const },
      { cost_source: "network_estimate" as const, flags: [], network_state: state },
    ],
  });
  it("Money: a row of a typed price and a confirmed one", () => {
    expect(grammarFor(mixed("confirmed"))).toBe("recorded");
    expect(grammarFor(mixed("estimated"))).toBe("estimated");
  });
  const c = (state: string) => ({ ID: "x", StartedAt: "2026-10-02T00:00:00Z", EndedAt: "2026-10-02T00:30:00Z", Cost: 20, PricePerKWh: 0.4, Currency: "USD", CostSource: "network_estimate", network_state: state, MaxPowerKW: 150 }) as unknown as Charge;
  it.each([["as stored", {}], ["as classified", { cost_source_effective: "network_estimate" }]])("Activity, %s", (_, extra) => {
    expect(chargeCostLine({ ...c("confirmed"), ...extra }).tone).toBe("ok");
    expect(chargeCostLine({ ...c("estimated"), ...extra }).tone).toBe("est");
  });
  it("the charge page", () => {
    expect(chargeCostHint({ ...c("confirmed"), cost_source_effective: "network_estimate" })).toBe("your charging-network rate, confirmed");
    expect(chargeCostHint({ ...c("estimated"), cost_source_effective: "network_estimate" })).toBe("estimated from a charging-network rate");
  });
});
