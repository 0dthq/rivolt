import { describe, expect, it } from "vitest";
import { lanes, LOOK, placeArrows, type Ends, type Px, type Way } from "./ways";
import tripFixture from "./__fixtures__/ways-trip.json";

// Screen px, y downwards: travelling east, the right-hand side is south (larger y).
const line = (...at: Px[]): Px[] => at.flatMap((p, i) => (i === 0 ? [p] : Array.from({ length: 20 }, (_, k) => [at[i - 1][0] + ((p[0] - at[i - 1][0]) * (k + 1)) / 20, at[i - 1][1] + ((p[1] - at[i - 1][1]) * (k + 1)) / 20] as Px)));
const leg = (way: Way, ...at: Px[]) => ({ way, pts: line(...at) });
const nearest = (pts: Px[], x: number) => pts.reduce((a, b) => (Math.abs(b[0] - x) < Math.abs(a[0] - x) ? b : a));
const gap = (a: Px, b: Px) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const sameRoad = [leg("out", [0, 100], [600, 100]), leg("back", [600, 100], [0, 100])];

describe("lanes", () => {
  it("puts each way of one road on its own right-hand side, meeting at both ends", () => {
    const [out, back] = lanes(sameRoad, LOOK.offset);
    expect(nearest(out, 300)[1]).toBeCloseTo(100 + LOOK.offset, 1);
    expect(nearest(back, 300)[1]).toBeCloseTo(100 - LOOK.offset, 1);
    expect(gap(out[out.length - 1], back[0])).toBeLessThan(0.5);
    expect(gap(back[back.length - 1], out[0])).toBeLessThan(0.5);
  });

  it("keeps the offset where the way back takes another road", () => {
    const [, back] = lanes([sameRoad[0], leg("back", [600, 100], [450, 200], [150, 200], [0, 100])], LOOK.offset);
    expect(nearest(back, 300)[1]).toBeCloseTo(200 - LOOK.offset, 1);
  });

  it("leaves no break where one drive of a way ends and the next begins, and never joins across a gap", () => {
    const [a, b] = lanes([leg("out", [0, 100], [300, 100]), leg("out", [300, 100], [600, 100])], LOOK.offset);
    expect(gap(a[a.length - 1], b[0])).toBeLessThan(0.5);
    expect(a[a.length - 1][1]).toBeCloseTo(100 + LOOK.offset, 1);
    const [c, d] = lanes([leg("out", [0, 100], [250, 100]), leg("out", [350, 100], [600, 100])], LOOK.offset);
    expect(gap(c[c.length - 1], d[0])).toBeGreaterThan(90);
  });

  it("has no bend where one drive turns off to the charger and the next comes back from it", () => {
    const [a, b] = lanes([leg("out", [0, 100], [300, 100], [300, 110]), leg("out", [300, 110], [300, 100], [600, 100])], LOOK.offset);
    for (const p of [...a, ...b].filter((q) => q[0] > 40 && q[0] < 560)) expect(p[1]).toBeCloseTo(100 + LOOK.offset, 1);
  });

  it("does not join across a stretch cut out of the line, however short it looks on screen", () => {
    // 2 px apart on screen, 400 m apart on the ground.
    const [a, b] = lanes([{ ...leg("out", [0, 100], [300, 100]), ends: [[-100, 40], [-99, 40]] as Ends }, { ...leg("out", [302, 100], [600, 100]), ends: [[-98.9953, 40], [-98, 40]] as Ends }], LOOK.offset);
    const whole = lanes([leg("out", [0, 100], [300, 100]), leg("out", [302, 100], [600, 100])], LOOK.offset);
    expect(a[a.length - 1][0]).toBeCloseTo(300, 0);
    expect(b[0][0]).toBeCloseTo(302, 0);
    expect(whole[0].length).toBeGreaterThan(1);
  });

  it("keeps a drive that ends where it began whole, and the next drive's own road its own", () => {
    const [round, next] = lanes([leg("out", [200, 100], [300, 100], [300, 200], [200, 200], [200, 100]), leg("out", [200, 100], [0, 100])], LOOK.offset);
    expect(Math.max(...round.map((p) => p[0]))).toBeGreaterThan(280);
    expect(Math.max(...next.map((p) => p[0]))).toBeLessThan(215);
  });

  it("leaves a line that is neither way where it is", () => {
    const local = leg("", [0, 40], [90, 40]);
    expect(lanes([local], LOOK.offset)[0]).toEqual(local.pts);
  });
});

// Zoomed far in, a long trip is well over a hundred thousand screen px: the page must not stop while the lanes are laid out again.
describe("a long trip zoomed in", () => {
  it("lays out both lanes and their arrows in a moment", () => {
    const road = Array.from({ length: 4400 }, (_, i) => [i * 30, i % 2 ? 6 : 0] as Px);
    const legs = [{ way: "out" as Way, pts: road }, { way: "back" as Way, pts: [...road].reverse() }];
    const started = performance.now();
    const arrows = placeArrows(lanes(legs, LOOK.offset).map((pts, i) => ({ way: legs[i].way, pts })), []);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(arrows).toBeDefined();
  }, 60_000);
});

describe("placeArrows", () => {
  const laid = () => lanes(sameRoad, LOOK.offset).map((pts, i) => ({ way: sameRoad[i].way, pts }));

  it("puts arrows along a straight stretch of each way, pointing the way it is driven, never two close together", () => {
    const arrows = placeArrows(laid(), []);
    expect(arrows.filter((a) => a.way === "out").map((a) => Math.round(a.rotate))).toEqual([0, 0, 0]);
    expect(arrows.filter((a) => a.way === "back").map((a) => Math.round(Math.abs(a.rotate)))).toEqual([180, 180, 180]);
    for (const [i, a] of arrows.entries()) for (const b of arrows.slice(i + 1)) expect(gap(a.at, b.at)).toBeGreaterThanOrEqual(36);
  });

  it("keeps clear of the stops and of the ends of the line", () => {
    const stop: Px = [300, 100];
    const arrows = placeArrows(laid(), [stop]);
    expect(arrows.length).toBeGreaterThan(0);
    for (const a of arrows) for (const p of [stop, [0, 100] as Px, [600, 100] as Px]) expect(gap(a.at, p)).toBeGreaterThanOrEqual(27);
  });

  it("draws none where there is no room: a short line, or one with no straight stretch", () => {
    expect(placeArrows([leg("out", [0, 0], [50, 0])], [])).toEqual([]);
    const zigzag = Array.from({ length: 40 }, (_, i) => [i * 10, i % 2 ? 14 : 0] as Px);
    expect(placeArrows([{ way: "out", pts: zigzag }], [])).toEqual([]);
  });

  it("draws none on a line that is neither way", () => {
    expect(placeArrows([leg("", [0, 0], [600, 0])], [])).toEqual([]);
  });
});

describe("the look", () => {
  it("has a head a phone can read, whose rim stays off the other lane", () => {
    expect(LOOK.arrowLong).toBeGreaterThanOrEqual(8);
    expect(LOOK.arrowLong).toBeLessThanOrEqual(9);
    for (const l of [LOOK, LOOK.card]) {
      expect(l.arrowWide).toBeGreaterThan(l.line);
      expect(l.arrowWide / 2 + l.rim).toBeLessThanOrEqual(2 * l.offset - l.line / 2 + 0.01);
      expect(2 * l.offset - l.line).toBeGreaterThanOrEqual(2);
      expect(2 * l.offset - l.line).toBeLessThanOrEqual(4);
    }
  });
});

describe("smooth drawing", () => {
  const turns = (p: Px[]) => p.slice(1, -1).map((q, i) => {
    const d = Math.atan2(p[i + 2][1] - q[1], p[i + 2][0] - q[0]) - Math.atan2(q[1] - p[i][1], q[0] - p[i][0]);
    return (Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) * 180) / Math.PI;
  });

  it("rounds a corner without leaving the road", () => {
    const [out] = lanes([leg("out", [0, 100], [200, 100], [200, 300])], LOOK.offset);
    expect(Math.max(...turns(out))).toBeLessThan(35);
    // The corner itself, offset to the right, stays within the radius of where the two straight lanes would cross.
    const corner: Px = [200 - LOOK.offset, 100 + LOOK.offset];
    expect(Math.min(...out.map((q) => gap(q, corner)))).toBeLessThan(LOOK.round / 2 + 1);
  });

  it("ends both ways on the stored point, in one, with no hook from a short turn there", () => {
    const [out, back] = lanes([leg("out", [0, 100], [600, 100], [600, 122]), leg("back", [600, 122], [600, 100], [0, 100])], LOOK.card.offset, 40);
    expect(gap(out[out.length - 1], [600, 122])).toBeLessThan(0.1);
    expect(gap(back[0], [600, 122])).toBeLessThan(0.1);
    // Past the corner that was the hook, neither line turns sharply.
    expect(Math.max(...turns(out), ...turns(back))).toBeLessThan(35);
  });

  it("puts three arrows on each way of a long trip, also where one end of it has only short straights", () => {
    // 700 px straight, then short straight pieces between bends.
    const steps = Array.from({ length: 6 }, (_, i) => [[700 + i * 70, 100 + (i % 2) * 30], [700 + i * 70 + 40, 100 + (i % 2) * 30]] as Px[]).flat();
    const road: Px[] = [[0, 100], ...steps, [1120, 100]];
    const legs = [leg("out", ...road), leg("back", ...[...road].reverse())];
    const arrows = placeArrows(lanes(legs, LOOK.offset).map((pts, i) => ({ way: legs[i].way, pts })), []);
    for (const way of ["out", "back"]) {
      const x = arrows.filter((a) => a.way === way).map((a) => a.at[0]).sort((a, b) => a - b);
      expect(x).toHaveLength(3);
      expect(x[2]).toBeGreaterThan(760);
    }
  });
});

// The made-up trip of the pictures, in the trip page's own pixels.
describe("the picture trip", () => {
  const trip = tripFixture as unknown as Record<string, Px[]>;
  for (const variant of ["same", "diff"]) {
    const legs = () => [leg("out", ...trip.d1), leg("out", ...trip.d2), leg("back", ...trip[variant + "4"]), leg("back", ...trip[variant + "5"])];

    it(`starts and ends each way on the stored points (${variant} road back)`, () => {
      const laid = lanes(legs(), LOOK.offset);
      for (const [lane, at, stored] of [[0, 0, trip.d1[0]], [1, -1, trip.d2[trip.d2.length - 1]], [2, 0, trip[variant + "4"][0]], [3, -1, trip[variant + "5"][trip[variant + "5"].length - 1]]] as [number, number, Px][]) {
        expect(gap(laid[lane].at(at)!, stored)).toBeLessThan(0.1);
      }
    });

    it(`has three arrows each way, one of them on the eastern part (${variant} road back)`, () => {
      const l = legs(), east = Math.max(...l.flatMap((d) => d.pts.map((p) => p[0])));
      const arrows = placeArrows(lanes(l, LOOK.offset).map((pts, i) => ({ way: l[i].way, pts })), trip.stops);
      for (const way of ["out", "back"]) {
        const mine = arrows.filter((a) => a.way === way);
        expect(mine).toHaveLength(3);
        expect(Math.max(...mine.map((a) => a.at[0]))).toBeGreaterThan(east - 90);
      }
    });
  }
});
