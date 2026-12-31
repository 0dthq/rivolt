import { describe, expect, it } from "vitest";
import { formatTire } from "./LivePanel";

describe("formatTire", () => {
  it("shows only the pressure for the word trucks send for a fine tire", () => {
    expect(formatTire(2.62, "OK")).toBe("38 psi");
    expect(formatTire(2.62, "normal")).toBe("38 psi");
  });
  it("keeps the truck's warning word beside the pressure", () => {
    expect(formatTire(2.0, "warning_soft")).toBe("29 psi · warning_soft");
  });
});
