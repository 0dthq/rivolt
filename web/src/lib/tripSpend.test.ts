import { describe, expect, it } from "vitest";
import { tripSpend } from "./planCost";

const day = (low: number, high: number, priced: number, unpriced: number) => ({ currency: "USD", estimate_basis: "observed", dcfc_spend_low: low, dcfc_spend_high: high, priced_stops: priced, unpriced_stops: unpriced }) as never;

describe("tripSpend", () => {
  it("adds the days up", () => {
    expect(tripSpend([day(10, 14, 1, 0), day(20, 20, 2, 0), undefined])).toEqual({ low: 30, high: 34, currency: "USD", unpriced: false });
  });
  it("says a stop is left out, on a priced day or a whole day of them", () => {
    expect(tripSpend([day(10, 14, 1, 1)])?.unpriced).toBe(true);
    expect(tripSpend([day(10, 14, 1, 0), day(0, 0, 0, 2)])?.unpriced).toBe(true);
  });
  it("is nothing when no stop has a price", () => {
    expect(tripSpend([day(0, 0, 0, 2), undefined])).toBeNull();
  });
});
