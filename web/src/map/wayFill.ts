// A hole the router could not close on one way of a there-and-back drive, filled along the road the other way took: it passes both ends,
// travelling the opposite direction, with that stretch recorded (not itself filled in), and no longer than could be driven in the seconds
// this way took across the hole. The iPhone's drive map is to take the same rule.
import { cleanTrace, haversine, MAX_SANE_SPEED_MPS, pathLengthM } from "../lib/trace";
import type { LatLng } from "./route";
import { FILL_SLACK_M, MAX_FILL_RATIO, secondsAcross, type SnapPoint } from "./snap";

// How far the other way's line may pass from an end of the hole: two lanes of one road, and a matcher's slack.
const NEAR_M = 30;

type Gap = { from: LatLng; to: LatLng };
type Way = { track: LatLng[]; idx: number[]; bare: boolean[]; gaps: Gap[] };

const same = (a: LatLng, b: LatLng) => a[0] === b[0] && a[1] === b[1];
const metres = (a: LatLng, b: LatLng) => haversine({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });

// The places on `line` passing within NEAR_M of `p`: the segment each is on, and the nearest point of it.
function places(line: LatLng[], p: LatLng): { seg: number; at: LatLng; off: number }[] {
  const k = Math.cos((p[0] * Math.PI) / 180);
  return line.slice(1).flatMap((b, seg) => {
    const a = line[seg], dy = b[0] - a[0], dx = (b[1] - a[1]) * k, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dy + (p[1] - a[1]) * k * dx) / l2)) : 0;
    const at: LatLng = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
    const off = metres(p, at);
    return off <= NEAR_M ? [{ seg, at, off }] : [];
  });
}

// The other way's line from beside `gap.to` to beside `gap.from`, turned round to run as the hole was driven; null when it does not explain it.
function along(other: Way, gap: Gap, seconds: number | null): LatLng[] | null {
  const chord = metres(gap.from, gap.to);
  let best: { road: LatLng[]; off: number } | null = null;
  // Opposite directions: the other way reaches the hole's far end first.
  for (const a of places(other.track, gap.to)) {
    for (const b of places(other.track, gap.from)) {
      if (b.seg < a.seg) continue;
      // A place beside a vertex of the line is that vertex: not twice.
      const road = [a.at, ...other.track.slice(a.seg + 1, b.seg + 1), b.at].filter((q, k, all) => k === 0 || metres(q, all[k - 1]) > 1);
      const off = a.off + b.off, length = pathLengthM(road.map(([lat, lon]) => ({ lat, lon })));
      if (length > MAX_FILL_RATIO * chord + FILL_SLACK_M || length < chord - 2 * NEAR_M) continue;
      // Nor a road the truck could not have driven in the time recorded.
      if (seconds !== null && length > MAX_SANE_SPEED_MPS * seconds + FILL_SLACK_M) continue;
      // Ground the router filled in on that way was not recorded either.
      if (other.bare.slice(a.seg, b.seg + 2).some(Boolean)) continue;
      // A hole of its own on the way: its chord is not a road.
      if (other.gaps.some((g) => { const i = other.track.findIndex((q) => same(q, g.from)); return i >= a.seg && i <= b.seg; })) continue;
      if (!best || off < best.off) best = { road: road.reverse(), off };
    }
  }
  return best?.road ?? null;
}

/** `recorded`: each leg's own positions with their times, as matched. */
export function fillFromOtherWay<W extends Way>(legs: W[], recorded: SnapPoint[][] = []): W[] {
  return legs.map((leg, n) => leg.gaps.reduce((done, gap) => {
    const i = done.track.findIndex((q, k) => same(q, gap.from) && !!done.track[k + 1] && same(done.track[k + 1], gap.to));
    if (i < 0) return done;
    // Cleaned as the matcher cleans them: one stray fix inside the hole must not hide how long it took. Pins go first: they have no
    // recorded time, and cleaning would keep a pin in place of the fix that lies on it.
    const seconds = secondsAcross(cleanTrace((recorded[n] ?? []).filter((q) => !q.pin)), gap.from, gap.to);
    for (const [m, other] of legs.entries()) {
      const road = m !== n ? along(other, gap, seconds) : null;
      if (!road) continue;
      return {
        ...done,
        track: [...done.track.slice(0, i + 1), ...road, ...done.track.slice(i + 1)],
        // Filled ground has no sample of its own: its colour is bridged from the hole's ends.
        idx: [...done.idx.slice(0, i + 1), ...road.map((_, k) => done.idx[k < road.length / 2 ? i : i + 1]), ...done.idx.slice(i + 1)],
        bare: [...done.bare.slice(0, i + 1), ...road.map(() => true), ...done.bare.slice(i + 1)],
        gaps: done.gaps.filter((g) => g !== gap),
      };
    }
    return done;
  }, leg));
}
