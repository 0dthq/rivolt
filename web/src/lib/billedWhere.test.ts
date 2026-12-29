import { describe, expect, it } from "vitest";
import { billedWhere } from "./billedWhere";

describe("billedWhere", () => {
  it("joins network, charger and city", () => {
    expect(billedWhere({ billed_vendor: "Electrify America", billed_charger: "Springfield Mall", billed_city: "Springfield" })).toBe("Electrify America · Springfield Mall");
    expect(billedWhere({ billed_vendor: "Electrify America", billed_charger: "Mall lot", billed_city: "Springfield" })).toBe("Electrify America · Mall lot · Springfield");
  });
  it("shows what there is", () => {
    expect(billedWhere({ billed_vendor: "Rivian", billed_city: "Springfield" })).toBe("Rivian · Springfield");
    expect(billedWhere({})).toBe("");
  });
});
