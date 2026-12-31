import { describe, expect, it } from "vitest";
import { inLanesOf, legLanes } from "./outings";

const home = { StartLat: 34.1, StartLon: -118.1 };
const at = (lat: number) => ({ EndLat: lat, EndLon: -118.1 });
const ways = (ends: number[]) => legLanes(home, ends.map(at)).map((l) => `${l.way}${l.loop ? " loop" : ""}`);

describe("legLanes", () => {
  it("a chain that comes home once is as before", () => expect(ways([34.3, 34.1])).toEqual(["out", "back"]));
  it("two home-to-home outings are each split where they turned", () => expect(ways([34.1, 34.1])).toEqual(["out loop", "out loop"]));
  it("two there-and-back pairs each get their own ways", () => expect(ways([34.3, 34.1, 34.2, 34.1])).toEqual(["out", "back", "out", "back"]));
  it("a loop and then a there-and-back", () => expect(ways([34.1, 34.3, 34.1])).toEqual(["out loop", "out", "back"]));
  it("tells nothing with no place recorded", () => expect(legLanes({ StartLat: 0, StartLon: 0 }, [{ EndLat: 0, EndLon: 0 }])).toEqual([]));
});

describe("inLanesOf", () => {
  const points = [0, 0, 0, 1, 1].map((leg, n) => ({ n, leg }));
  it("cuts a loop leg at its turn, the turning point in both", () => {
    const r = inLanesOf(points, [{ way: "out", loop: true }, { way: "out", loop: true }], (own) => (own.length === 3 ? 1 : null));
    expect(r.ways).toEqual(["out", "back", "out"]);
    expect(r.points.map((p) => [p.n, p.leg])).toEqual([[0, 0], [1, 0], [1, 1], [2, 1], [3, 2], [4, 2]]);
  });
});
