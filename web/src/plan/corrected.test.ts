import { describe, expect, it } from "vitest";
import { raisedLine } from "./corrected";

describe("a raised charge", () => {
  it.each([
    [{ DepartureSoC: 74, PlannedDepartureSoC: 62, ChargeLonger: "cold" }, "Charge to 74% instead of 62%: cold"],
    [{ DepartureSoC: 80, PlannedDepartureSoC: 70, ChargeLonger: "setup" }, "Charge to 80% instead of 70%: your truck's setup"],
    [{ DepartureSoC: 88, PlannedDepartureSoC: 62, ChargeLonger: "cold" }, "Charge to 88% instead of 62%: cold. The last part, over 80%, takes much longer"],
    [{ DepartureSoC: 62, ChargeLonger: "cold" }, null],
    [{ DepartureSoC: 62 }, null],
  ] as const)("%o", (w, line) => expect(raisedLine(w)).toBe(line));
  it("says to raise the truck's own limit first, only where it is lower", () => {
    const w = { DepartureSoC: 74, PlannedDepartureSoC: 62, ChargeLonger: "snow" } as const;
    expect(raisedLine(w, 70)).toBe("Charge to 74% instead of 62%: snow. Set the truck's charge limit to 74% first");
    expect(raisedLine(w, 74)).toBe("Charge to 74% instead of 62%: snow");
  });
});
