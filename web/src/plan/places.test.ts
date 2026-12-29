import { describe, expect, it, vi } from "vitest";
import { askPlaceName, savedPlaceChips } from "./places";

const home = { latitude: 44, longitude: -100, label: "Home" };
const f = (id: string, label: string, latitude: number, address?: string) => ({ id, label, latitude, longitude: -101, ...(address ? { address } : {}) });

describe("savedPlaceChips", () => {
  it("lists each saved place once, under its own key, and leaves the one at home to the Home chip", () => {
    const chips = savedPlaceChips([f("a", "CB", 45), f("b", "Work", 46), { id: "h", label: "House", latitude: 44, longitude: -100 }], home);
    expect(chips.map((c) => [c.key, c.label])).toEqual([["a", "CB"], ["b", "Work"]]);
  });
  it("tells two of one name apart by town or street, else by a number", () => {
    expect(savedPlaceChips([f("a", "CB", 45, "CB, Elm Street, Pierre"), f("b", "cb", 46)], null).map((c) => c.label)).toEqual(["CB · Elm Street", "cb"]);
    expect(savedPlaceChips([f("a", "CB", 45), f("b", "CB", 46), f("c", "CB 2", 47)], null).map((c) => c.label)).toEqual(["CB", "CB 3", "CB 2"]);
    expect(savedPlaceChips([f("a", "CB", 45, "Pierre, SD"), f("b", "CB", 46, "Pierre, SD")], null).map((c) => c.label)).toEqual(["CB · Pierre", "CB 2"]);
  });
});

describe("askPlaceName", () => {
  const saved = [f("a", "CB", 45)];
  const answers = (...a: (string | null)[]) => vi.fn(() => a.shift() ?? null);
  it("takes a new name at once", () => {
    const ask = answers(" Cabin ");
    expect(askPlaceName(saved, "", ask)).toBe("Cabin");
    expect(ask).toHaveBeenCalledTimes(1);
  });
  it("says the name is taken and takes another, the same one again, or nothing", () => {
    const ask = answers("cb", "Cabin");
    expect(askPlaceName(saved, "", ask)).toBe("Cabin");
    expect(ask.mock.calls[1]).toEqual([expect.stringContaining("You already have a place called CB."), "cb"]);
    expect(askPlaceName(saved, "", answers("CB", "CB"))).toBe("CB");
    expect(askPlaceName(saved, "", answers("CB", null))).toBeNull();
  });
});
