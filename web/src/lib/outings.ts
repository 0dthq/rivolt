// A merged round trip that came home partway is several outings (two school runs, say). Each has its own way there and back, so each gets
// its own lanes; legWays (driveReceipt.ts) alone answers only for a chain that comes home once, at its end.
import { legWays } from "./driveReceipt";

type End = { EndLat: number; EndLon: number };
/** `loop`: the leg is a whole outing by itself (home to home), so where it turned splits it in two. */
export type LegLane = { way: "out" | "back"; loop: boolean };

/** One entry per leg; empty when the ways can't be told. */
export function legLanes(start: { StartLat: number; StartLon: number }, legs: End[]): LegLane[] {
  const set = (lat: number, lon: number) => !!(lat || lon);
  const last = legs[legs.length - 1];
  const [lat, lon] = last && set(last.EndLat, last.EndLon) ? [last.EndLat, last.EndLon] : [start.StartLat, start.StartLon];
  if (!set(lat, lon)) return [];
  const k = Math.cos((lat * Math.PI) / 180);
  const home = (l: End) => set(l.EndLat, l.EndLon) && Math.hypot(l.EndLat - lat, (l.EndLon - lon) * k) < 0.005; // about 500 m, as legWays
  const outings: End[][] = [[]];
  legs.forEach((l, i) => {
    outings[outings.length - 1].push(l);
    if (home(l) && i < legs.length - 1) outings.push([]);
  });
  const lanes = outings.map((outing): LegLane[] => {
    if (outings.length > 1 && outing.length === 1 && home(outing[0])) return [{ way: "out", loop: true }];
    return legWays(start, outing).map((way) => ({ way, loop: false }));
  });
  return lanes.every((l, i) => l.length === outings[i].length) ? lanes.flat() : [];
}

/**
 * The points of each leg (`leg` says which) renumbered into lanes: a loop leg is cut at `turnOf`, the turning point in both halves so the two
 * meet. A turn at or before the first point (a zoomed stretch starting after it) makes them all the way back. Points come back in leg order with `leg` now the lane's index.
 */
export function inLanesOf<T extends { leg?: number }>(points: T[], lanes: LegLane[], turnOf: (own: T[], leg: number) => number | null): { ways: ("out" | "back")[]; points: T[] } {
  const ways: ("out" | "back")[] = [];
  const out: T[] = [];
  lanes.forEach(({ way, loop }, i) => {
    const own = points.filter((p) => p.leg === i);
    const put = (part: T[], w: "out" | "back") => { for (const p of part) out.push({ ...p, leg: ways.length }); ways.push(w); };
    const turn = loop ? turnOf(own, i) : null;
    if (turn === null || turn >= own.length - 1) put(own, way);
    else if (turn <= 0) put(own, "back");
    else { put(own.slice(0, turn + 1), "out"); put(own.slice(turn), "back"); }
  });
  return { ways, points: out };
}
