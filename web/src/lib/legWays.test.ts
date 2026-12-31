import { expect, it } from "vitest";
import { legWays } from "./driveReceipt";

const home = { StartLat: 30, StartLon: -97 };
const ends = (...lats: number[]) => lats.map((EndLat) => ({ EndLat, EndLon: EndLat ? -97 : 0 }));

it("there up to the farthest stop, back after it", () => {
  expect(legWays(home, ends(30.2, 30.5, 30))).toEqual(["out", "out", "back"]);
});

it("home between two errands has no there and back", () => {
  expect(legWays(home, ends(30.1, 30, 30.3, 30))).toEqual([]);
  expect(legWays(home, ends(30.3, 30, 30.1, 30))).toEqual([]);
});

it("the start recorded down the road doesn't hide that the truck was home partway", () => {
  const late = { StartLat: 30.008, StartLon: -97 };
  expect(legWays(late, ends(30.1, 30, 30.3, 30))).toEqual([]);
  expect(legWays(late, ends(30.3, 30, 30.1, 30))).toEqual([]);
});

it("a leg with no recorded end is not the farthest stop, and a trip with neither end nor start recorded has no ways", () => {
  expect(legWays(home, ends(30.5, 30.2, 0, 30))).toEqual(["out", "back", "back", "back"]);
  expect(legWays({ StartLat: 0, StartLon: 0 }, ends(30.5, 0))).toEqual([]);
});
