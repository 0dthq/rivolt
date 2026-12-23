import { describe, expect, it } from "vitest";
import { chargeStats } from "./analytics";
import type { Charge } from "./api";
import type { MonthSummary } from "./ledger";
import { spendOfCharges, spendOfMonths, spendText } from "./nowSpend";

const month = (total: number, by_source: Record<string, number>) => ({ spend: { total, by_source } }) as unknown as MonthSummary;
const charge = (o: Partial<Charge>) => ({ StartedAt: "2026-05-01T10:00:00Z", EndedAt: "2026-05-01T11:00:00Z", EnergyAddedKWh: 40, Cost: 20, Currency: "USD", ...o }) as Charge;

describe("the Now page's spent", () => {
  it.each(["network_estimate", "observed_estimate"])("is marked when a month contains a %s", (src) => {
    expect(spendText(spendOfMonths([month(10, { rivian: 10 }), month(20, { rivian: 5, [src]: 15 })], "USD"))).toBe("~$30.00");
    expect(spendText(spendOfCharges(chargeStats([charge({ cost_source_effective: "rivian" }), charge({ cost_source_effective: src as Charge["cost_source_effective"] })])))).toBe("~$40.00");
  });
  it("is plain when everything was billed, entered or at the home rate", () => {
    expect(spendText(spendOfMonths([month(30, { rivian: 10, user: 5, home_rate: 15, network_estimate: 0 })], "USD"))).toBe("$30.00");
    expect(spendText(spendOfCharges(chargeStats([charge({ cost_source_effective: "rivian" })])))).toBe("$20.00");
    expect(spendText(null)).toBe("—");
  });
});
