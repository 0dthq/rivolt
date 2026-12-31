import { describe, expect, it } from "vitest";
import { legsSummary, parkedText, stopLabels } from "./legsSummary";

describe("legsSummary", () => {
  it("lists the parked times", () => {
    expect(legsSummary([{ parkedMinAfter: 13 }, { parkedMinAfter: 19 }, {}])).toBe("3 legs · parked 13 min, 19 min");
  });
  it("counts them past three", () => {
    expect(legsSummary([{ parkedMinAfter: 1 }, { parkedMinAfter: 2 }, { parkedMinAfter: 3 }, { parkedMinAfter: 4 }, {}])).toBe("5 legs · parked 4 times");
  });
  it("says only the leg count with no stops", () => {
    expect(legsSummary([{}, {}])).toBe("2 legs");
  });
  it("writes hours", () => {
    expect(parkedText(65)).toBe("1 h 5 min");
    expect(parkedText(120)).toBe("2 h");
    expect(parkedText(60)).toBe("1 h");
    expect(legsSummary([{ parkedMinAfter: 120 }, {}])).toBe("2 legs · parked 2 h");
  });
});

describe("stopLabels", () => {
  const at = (lat: number, min: number) => ({ lat, lon: 10, min });

  it("says two stops at one place in one label, and a stop elsewhere in its own", () => {
    expect(stopLabels([at(10, 22), at(10.0004, 9), at(10.05, 75)])).toEqual([
      { lat: 10, lon: 10, label: "Parked 22 min, 9 min" },
      { lat: 10.05, lon: 10, label: "Parked 1 h 15 min" },
    ]);
  });

  it("counts them past three at one place", () => {
    expect(stopLabels([at(10, 1), at(10, 2), at(10, 3), at(10, 4)])).toEqual([{ lat: 10, lon: 10, label: "Parked 4 times" }]);
  });
});
