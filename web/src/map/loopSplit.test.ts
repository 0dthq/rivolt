import { describe, expect, it } from "vitest";
import { loopSplit } from "./loopSplit";

// Made-up roads: metres east and north of a made-up spot, a point about every 100 m.
const at = (x: number, y: number) => ({ lat: 32 + y / 111_195, lon: -96 + x / (111_195 * Math.cos((32 * Math.PI) / 180)) });
const road = (...corners: [number, number][]) => corners.slice(1).flatMap(([bx, by], i) => {
  const [ax, ay] = corners[i], n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 100));
  return Array.from({ length: n }, (_, k) => at(ax + ((bx - ax) * (k + 1)) / n, ay + ((by - ay) * (k + 1)) / n));
});
const from0 = (...c: [number, number][]) => [at(0, 0), ...road([0, 0], ...c)];

describe("loopSplit", () => {
  it("splits an out and back on one road where it turned", () => {
    const pts = from0([0, 2000], [1500, 2000], [0, 2000], [0, 0]);
    const s = loopSplit(pts)!;
    expect(pts[s.turn!]).toEqual(at(1500, 2000));
  });

  it("splits a drive still under way once it is heading back on its own road", () => {
    const pts = from0([0, 2000], [1500, 2000], [0, 2000], [0, 1500]);
    expect(loopSplit(pts)).toBeNull();
    expect(pts[loopSplit(pts, true)!.turn!]).toEqual(at(1500, 2000));
    // Still heading out, and only just turned: no road driven both ways yet.
    expect(loopSplit(from0([0, 2000], [1500, 2000]), true)).toEqual({ turn: null });
    expect(loopSplit(from0([0, 2000], [1500, 2000], [1200, 2000]), true)).toEqual({ turn: null });
  });

  it("gives a loop with no shared road no turn", () => {
    expect(loopSplit(from0([0, 1000], [1000, 1000], [1000, 0], [0, 0]))).toEqual({ turn: null });
  });

  it("does not take a wait's wandering fixes for road driven both ways", () => {
    const loop = from0([0, 1000], [1000, 1000], [1000, 0], [0, 0]);
    // A long wait at the far corner, the fixes wandering a few metres to and fro.
    const wait = Array.from({ length: 600 }, (_, i) => at(1000 + (i % 2) * 4, 1000 + (i % 3)));
    expect(loopSplit([...loop.slice(0, 21), ...wait, ...loop.slice(21)])).toEqual({ turn: null });
  });

  it("splits a drive with no fix around its turn at the farthest recorded point", () => {
    const pts = from0([4000, 0], [0, 0]).filter((p) => p.lon < at(3000, 0).lon);
    const s = loopSplit(pts)!;
    expect(pts[s.turn!].lon).toBeCloseTo(at(2900, 0).lon, 4);
  });

  it("turns at the point with the most road shared when two are about as far", () => {
    // Out 2 km, a small block at the far end, and back: the block's corners are all about as far as its end.
    const pts = from0([2000, 0], [2000, 100], [1900, 100], [1900, 0], [0, 0]);
    const s = loopSplit(pts)!;
    expect(pts[s.turn!].lon).toBeGreaterThan(at(1850, 0).lon);
  });

  it("leaves alone a drive that ends elsewhere, a short one and one that never left", () => {
    expect(loopSplit(from0([0, 2000], [0, 600]))).toBeNull();
    expect(loopSplit(from0([700, 0], [0, 0]))).toBeNull();
    expect(loopSplit(from0(...Array.from({ length: 20 }, (_, i) => [i % 2 ? 0 : 150, 0] as [number, number])))).toBeNull();
    expect(loopSplit([])).toBeNull();
  });

  it("skips points with no position", () => {
    const pts = [{ lat: 0, lon: 0 }, ...from0([2000, 0], [0, 0])];
    expect(pts[loopSplit(pts)!.turn!]).toEqual(at(2000, 0));
  });
});
