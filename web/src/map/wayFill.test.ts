import { describe, expect, it } from "vitest";
import { fillFromOtherWay } from "./wayFill";
import type { LatLng } from "./route";

// Made-up ground: metres north and east of the equator's origin.
const at = (north: number, east: number): LatLng => [north / 111_195, east / 111_195];
// Out: east along a road that bends 80 m north half way, nothing recorded between 500 m and 1500 m.
const out = {
  track: [at(0, 0), at(0, 500), at(0, 1500), at(0, 2000)],
  idx: [0, 1, 2, 3], bare: [false, false, false, false],
  gaps: [{ from: at(0, 500), to: at(0, 1500) }],
};
// Back: the same road 8 m to the north, recorded all the way, over the bend.
const back = {
  track: [at(8, 2000), at(8, 1500), at(8, 1200), at(88, 1000), at(8, 800), at(8, 500), at(8, 0)],
  idx: [4, 5, 6, 7, 8, 9, 10], bare: [false, false, false, false, false, false, false], gaps: [] as { from: LatLng; to: LatLng }[],
};
const north = (p: LatLng) => Math.round(p[0] * 111_195), east = (p: LatLng) => Math.round(p[1] * 111_195);

describe("fillFromOtherWay", () => {
  it("fills a hole along the road the way back took, in the order driven", () => {
    const [filled, other] = fillFromOtherWay([out, back]);
    expect(filled.gaps).toEqual([]);
    expect(filled.track.map(east)).toEqual([0, 500, 500, 800, 1000, 1200, 1500, 1500, 2000]);
    expect(filled.track.map(north)).toEqual([0, 0, 8, 8, 88, 8, 8, 0, 0]);
    expect(filled.idx).toHaveLength(filled.track.length);
    expect(filled.bare).toEqual([false, false, true, true, true, true, true, false, false]);
    expect(other).toBe(back);
  });

  // 1 km of road: fine in a minute, not in ten seconds.
  it("leaves a hole the way could not have driven in the time it recorded", () => {
    const recorded = (seconds: number) => [[{ lat: at(0, 500)[0], lon: at(0, 500)[1], t: 0 }, { lat: at(0, 1500)[0], lon: at(0, 1500)[1], t: seconds }]];
    expect(fillFromOtherWay([out, back], recorded(60))[0].gaps).toEqual([]);
    expect(fillFromOtherWay([out, back], recorded(10))[0]).toBe(out);
    const [from, to] = recorded(10)[0];
    const stray = { lat: at(5000, 1000)[0], lon: at(5000, 1000)[1], t: 5 };
    expect(fillFromOtherWay([out, back], [[from, stray, to]])[0]).toBe(out);
    // The start pin on the first fix.
    expect(fillFromOtherWay([out, back], [[{ ...from, t: -60, pin: true }, from, to]])[0]).toBe(out);
  });

  it.each([
    ["the way back passes 200 m from an end", { ...back, track: back.track.map(([la, lo]) => [la + 200 / 111_195, lo] as LatLng) }],
    ["the way back takes a street 60 m over and rejoins past both ends", { ...back, track: [at(8, 2000), at(8, 1800), at(68, 1800), at(68, 200), at(8, 200), at(8, 0)], idx: [0, 1, 2, 3, 4, 5], bare: [false, false, false, false, false, false] }],
    ["the way back goes the same direction", { ...back, track: [...back.track].reverse() }],
    ["the way back has its own hole there", { ...back, gaps: [{ from: at(8, 1500), to: at(8, 1200) }] }],
    ["the way back goes a long way round", { ...back, track: [at(8, 2000), at(8, 1500), at(2000, 1000), at(8, 500), at(8, 0)], idx: [0, 1, 2, 3, 4], bare: [false, false, false, false, false] }],
    ["the way back only has that stretch as a router filled it", { ...back, bare: [false, false, false, true, false, false, false] }],
  ])("leaves the hole when %s", (_, other) => {
    const [filled] = fillFromOtherWay([out, other]);
    expect(filled).toBe(out);
  });
});
