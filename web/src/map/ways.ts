// The way there and the way back drawn as two lanes: each line sits to the right of its own direction of travel, so one road
// driven both ways reads as two lines, with arrowheads on straight stretches saying which way each runs. Lanes are built in screen
// pixels, so they join at the trip's ends and the arrows keep their spacing at any zoom.
import type { Map as MlMap } from "maplibre-gl";
import look from "./wayLook.json";

export type Way = "out" | "back" | "";
// The colours, widths and head shape are in wayLook.json, which the iPhone's tests hold its own numbers to.
export const WAY_LIGHT = look.colors.light;
export const WAY_DARK = look.colors.dark;

// Widths and offsets in CSS px, on the overview map and on the shared card's map.
export const LOOK = { ...look.map, card: look.card };

export type Px = [number, number];
const dist = (a: Px, b: Px) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const lengthsOf = (p: Px[]) => p.reduce<number[]>((s, q, i) => (s.push(i ? s[i - 1] + dist(p[i - 1], q) : 0), s), []);

function fromChord(p: Px, a: Px, b: Px) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return dist(p, [a[0] + t * dx, a[1] + t * dy]);
}
function simplify(p: Px[], tol: number): Px[] {
  if (p.length < 3) return p;
  let at = 0, far = 0;
  for (let i = 1; i < p.length - 1; i++) { const d = fromChord(p[i], p[0], p[p.length - 1]); if (d > far) { far = d; at = i; } }
  return far <= tol ? [p[0], p[p.length - 1]] : [...simplify(p.slice(0, at + 1), tol).slice(0, -1), ...simplify(p.slice(at), tol)];
}
// A short turn right at a drive's end reads as a hook once there are two lanes: drop it.
function unhook(p: Px[], reach: number, keepFirst: boolean, keepLast: boolean): Px[] {
  const q = p.slice();
  const turn = (a: Px, b: Px, c: Px) => { const d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]); return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); };
  // Between two drives the hook's end goes; a way's own first and last point stay, and the corner beside them goes instead.
  while (q.length > 2 && dist(q[0], q[1]) < reach && turn(q[0], q[1], q[2]) > 0.8 && fromChord(q[keepFirst ? 1 : 0], q[keepFirst ? 0 : 1], q[2]) < 5) q.splice(keepFirst ? 1 : 0, 1);
  while (q.length > 2 && dist(q[q.length - 1], q[q.length - 2]) < reach && turn(q[q.length - 3], q[q.length - 2], q[q.length - 1]) > 0.8 && fromChord(q[q.length - (keepLast ? 2 : 1)], q[q.length - (keepLast ? 1 : 2)], q[q.length - 3]) < 5) q.splice(keepLast ? q.length - 2 : q.length - 1, 1);
  return q;
}
// The drawn line is each point averaged with what is up to `window` px of line either side of it: corners and short zigzags turn into
// curves, at most half the window off the road. The window closes at the two ends, so they stay where they are.
function smooth(p: Px[], window: number): Px[] {
  if (p.length < 3) return p;
  const { pts } = densify(p, 2, 2 * window), s = lengthsOf(pts), total = s[s.length - 1];
  const sum: Px[] = [[0, 0]];
  for (const q of pts) sum.push([sum[sum.length - 1][0] + q[0], sum[sum.length - 1][1] + q[1]]);
  let lo = 0, hi = 0;
  return pts.map((q, i) => {
    const w = Math.min(window, s[i], total - s[i]);
    if (w < 0.01) return q;
    while (s[lo] < s[i] - w) lo++;
    while (lo > 0 && s[lo - 1] >= s[i] - w) lo--;
    if (hi < i) hi = i;
    while (hi > i && s[hi] > s[i] + w) hi--;
    while (hi + 1 < pts.length && s[hi + 1] <= s[i] + w) hi++;
    // As many points each side, so a long straight beside a corner does not drag it along.
    const n = Math.min(i - lo, hi - i);
    return [(sum[i + n + 1][0] - sum[i - n][0]) / (2 * n + 1), (sum[i + n + 1][1] - sum[i - n][1]) / (2 * n + 1)] as Px;
  });
}
// Points every `step` px within `reach` of each vertex, where a lane bends or eases in; the straight middle of a long segment needs none, so
// the work does not grow with the zoom. `at` says where each vertex landed.
function densify(p: Px[], step: number, reach: number): { pts: Px[]; at: number[] } {
  const pts: Px[] = [p[0]], at = [0];
  for (let i = 1; i < p.length; i++) {
    const a = p[i - 1], b = p[i], len = dist(a, b);
    const to = (d: number) => pts.push(len ? [a[0] + ((b[0] - a[0]) * d) / len, a[1] + ((b[1] - a[1]) * d) / len] : b);
    const run = (from: number, until: number) => {
      const n = Math.max(1, Math.ceil((until - from) / step));
      for (let k = 1; k <= n; k++) to(from + ((until - from) * k) / n);
    };
    if (len <= 2 * reach) run(0, len);
    else { run(0, reach); to(len - reach); run(len - reach, len); }
    at.push(pts.length - 1);
  }
  return { pts, at };
}
function cross(a: Px, b: Px, c: Px, d: Px): Px | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
  if (!den) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * rx, a[1] + t * ry] : null;
}
// The inner side of a tight bend folds over itself: cut the little loops out, those under 64 px round.
function unloop(p: Px[]): Px[] {
  const q = p.slice();
  for (let i = 0; i < q.length - 3; i++) {
    let run = 0, to = 0, x: Px | null = null;
    for (let j = i + 2; j < q.length - 1; j++) {
      run += dist(q[j - 1], q[j]);
      if (run > 64) break;
      const c = cross(q[i], q[i + 1], q[j], q[j + 1]);
      if (c) { to = j; x = c; }
    }
    if (x) q.splice(i + 1, to - i, x);
  }
  return q;
}

// A turn narrower than the two lanes leaves the inner one running into it and back over itself, a short stick. It turns where its two halves
// are still a line's width apart instead. Lanes lie right of their travel, so a road really driven in and out has its halves apart already.
// One pass: a long raw trace has many turns.
function untail(p: Px[], width: number = LOOK.line, least = 6, most = 32): Px[] {
  const s = lengthsOf(p), total = s[s.length - 1] ?? 0;
  const at = (d: number): Px => {
    let k = 1, high = p.length - 1;
    while (k < high) { const mid = (k + high) >> 1; if (s[mid] < d) k = mid + 1; else high = mid; }
    const t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0;
    return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * t, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * t];
  };
  const thin = (m: number, d: number) => m - d >= 0 && m + d <= total && dist(at(m - d), at(m + d)) < width;
  const out: Px[] = [];
  let next = 0, done = 0; // the first point not yet copied, and how far along the last cut reaches
  for (let k = 1; k < p.length - 1; k++) {
    if (s[k] <= done || !thin(s[k], least)) continue;
    let d = least;
    while (d < most && thin(s[k], d + 1)) d++;
    if (d >= most || s[k] - d < done) continue; // halves that stay together are one road both sides of a long turn, not a stick
    while (next < p.length && s[next] < s[k] - d) out.push(p[next++]);
    done = s[k] + d;
    out.push(at(s[k] - d), at(done));
    while (next < p.length && s[next] <= done) next++;
  }
  return next ? out.concat(p.slice(next)) : p;
}

export type Ends = [[number, number], [number, number]]; // where a leg starts and ends, [lon, lat]
type Leg = { way: Way; pts: Px[]; ends?: Ends };
const metres = (a: [number, number], b: [number, number]) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 111_195;
// Two legs meet when one ends where the next starts, on the ground: a stretch cut out for privacy can be a few px on a small picture.
const meets = (a: Leg, b: Leg) => (a.ends && b.ends ? metres(a.ends[1], b.ends[0]) < 100 : dist(a.pts[a.pts.length - 1], b.pts[0]) < 1);

// lanes moves each leg `offset` px to the right of its travel, easing to nothing over the first and last `taper` px of its way. Legs of one
// way that meet are offset as one line, so there is no break where one drive ends and the next begins; legs with ground between them stay
// apart (a cut-off stretch is never joined). A leg that is neither way keeps its own line.
export function lanes(legs: Leg[], offset: number, taper = 28, radius = LOOK.round): Px[][] {
  const out = legs.map((l) => l.pts);
  // Several outings (there, back, there, back): each turn is closed below, so the lanes ease in only at the trip's own start and end.
  const several = legs.filter((l, i) => i > 0 && l.way && legs[i - 1].way && l.way !== legs[i - 1].way).length > 1;
  for (const way of ["out", "back"] as const) {
    const chains: number[][] = [];
    legs.forEach((l, i) => {
      if (l.way !== way || l.pts.length < 2) return;
      const last = chains[chains.length - 1];
      if (last && meets(legs[last[last.length - 1]], l)) last.push(i);
      else chains.push([i]);
    });
    // Each drive is unhooked before they are chained: the turn into a charger and out again would otherwise bend the lane at the stop.
    // `starts` is the point of the chain at which each drive begins.
    const built = chains.map((c) => {
      const p: Px[] = [], starts: number[] = [];
      for (const i of c) {
        let q = smooth(unhook(simplify(legs[i].pts, 1.2), taper * 0.7, i === c[0], i === c[c.length - 1]), radius);
        const shared = p.length > 0 && dist(p[p.length - 1], q[0]) < 0.5;
        if (shared) q = q.slice(1);
        starts.push(shared ? p.length - 1 : p.length);
        for (const point of q) p.push(point);
      }
      const { pts, at } = densify(p, 4, Math.max(32, taper + 4));
      return { pts, starts: starts.map((k) => at[k]) };
    });
    const centres = built.map((b) => b.pts);
    const total = centres.reduce((sum, p) => sum + lengthsOf(p)[p.length - 1], 0);
    let before = 0;
    centres.forEach((p, c) => {
      const s = lengthsOf(p);
      // Never more than half a short first or last outing: its turn has to stay two lanes.
      const length = s[s.length - 1];
      const easeIn = chains[c].includes(0) ? Math.min(taper, length / 2) : 0, easeOut = chains[c].includes(legs.length - 1) ? Math.min(taper, length / 2) : 0;
      const normal = (k: number): Px => { const d = dist(p[k], p[k + 1]) || 1; return [-(p[k + 1][1] - p[k][1]) / d, (p[k + 1][0] - p[k][0]) / d]; };
      const moved = p.map((q, k) => {
        // The normal over a few px each side, so a wiggle in the road does not fold the lane.
        const a = normal(Math.max(0, k - 2)), m0 = normal(Math.max(0, k - 1)), b = normal(Math.min(p.length - 2, k)), d = normal(Math.min(p.length - 2, k + 1));
        let x = a[0] + m0[0] + b[0] + d[0], y = a[1] + m0[1] + b[1] + d[1];
        const m = Math.hypot(x, y);
        if (m < 0.4) [x, y] = b; else { x /= m; y /= m; }
        const miter = Math.min(1.5, 1 / Math.max(0.3, x * b[0] + y * b[1]));
        const at = before + s[k];
        const t = Math.max(0, Math.min(1, ...(several ? [easeIn ? s[k] / easeIn : 1, easeOut ? (length - s[k]) / easeOut : 1] : [at / taper, (total - at) / taper])));
        const o = offset * miter * t * t * (3 - 2 * t);
        return [q[0] + x * o, q[1] + y * o] as Px;
      });
      // Back into its drives, each keeping its own line to press.
      const { starts } = built[c];
      chains[c].forEach((i, k) => {
        const own = unloop(moved.slice(starts[k], k + 1 < starts.length ? starts[k + 1] + 1 : undefined));
        out[i] = offset ? untail(own) : own; // one line alone has no second half to fold onto
      });
      before += s[s.length - 1];
    });
  }
  // Where a drive turns back its two lanes lie a few px apart: the way there runs across into the way back, so no turn is left open.
  for (let i = 1; offset && i < legs.length; i++) {
    const a = legs[i - 1], b = legs[i];
    if (!a.way || !b.way || a.way === b.way || a.pts.length < 2 || b.pts.length < 2) continue;
    const turn = a.ends && b.ends ? metres(a.ends[1], b.ends[0]) < 1 : dist(a.pts[a.pts.length - 1], b.pts[0]) < 1;
    if (turn && dist(out[i - 1][out[i - 1].length - 1], out[i][0]) > 0.5) out[i - 1] = [...out[i - 1], out[i][0]];
  }
  return out;
}

export type Arrow = { way: "out" | "back"; at: Px; rotate: number };

// placeArrows puts two or three arrows on each way: only where `window` px of the lane run straight (the heading is that stretch's), none
// within `clear` px of a dot or of the lane's ends, never two close together, none between two legs that do not meet (nothing is drawn there),
// and none on or beside a `faded` stretch of either way: what is not known to be driven points nowhere.
export function placeArrows(legs: { way: Way; pts: Px[] }[], avoid: Px[], window = 24, clear = 28, faded: Px[][] = []): Arrow[] {
  const ways = (["out", "back"] as const).flatMap((way) => {
    const own = legs.filter((l) => l.way === way && l.pts.length);
    const p = own.flatMap((l) => l.pts), s = lengthsOf(p);
    // Where one leg ends away from where the next starts, as distances along `p`.
    const holes: [number, number][] = [];
    let next = 0;
    for (const l of own) {
      if (next && s[next] - s[next - 1] > 1) holes.push([s[next - 1], s[next]]);
      next += l.pts.length;
    }
    return p.length < 2 ? [] : [{ way, p, s, holes }];
  });
  if (!ways.length) return [];
  // The shorter way decides how many, so both carry the same number.
  const shortest = Math.min(...ways.map((w) => w.s[w.s.length - 1]));
  const n = shortest > 240 ? 3 : 2;
  const found: Arrow[] = [];
  for (const { way, p, s, holes } of ways) {
    const total = s[s.length - 1];
    const at = (d: number): Px => {
      let k = 1, high = p.length - 1;
      while (k < high) { const mid = (k + high) >> 1; if (s[mid] < d) k = mid + 1; else high = mid; }
      const t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0;
      return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * t, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * t];
    };
    // The places that are straight over `w` px and `keep` px from a stop or an end of the line.
    const places = (w: number, keep: number, bend: number) => {
      const straight: { d: number; at: Px; rotate: number; room: number }[] = [];
      const step = Math.max(3, total / 4000); // a few thousand places to look at, however far the map is zoomed in
      for (let d = Math.max(w / 2, keep); d <= total - Math.max(w / 2, keep); d += step) {
        if (holes.some(([from, to]) => d + w / 2 > from && d - w / 2 < to)) continue;
        const a = at(d - w / 2), b = at(d + w / 2), mid = at(d);
        if (dist(a, b) < w * 0.95) continue;
        let bent = false;
        for (let e = d - w / 2; e <= d + w / 2; e += 3) if (fromChord(at(e), a, b) > bend) bent = true;
        if (bent || [p[0], p[p.length - 1], ...avoid].some((q) => dist(mid, q) < keep)) continue;
        if (faded.some((line) => distTo(mid, line) < LOOK.arrowLong)) continue;
        // How far the same heading holds around it, up to 40 px each way: a long straight is the better place.
        let room = 0;
        while (room < 40 && d - room - 4 >= 0 && d + room + 4 <= total && fromChord(mid, at(d - room - 4), at(d + room + 4)) <= 2) room += 4;
        straight.push({ d, at: mid, rotate: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI, room });
      }
      return straight;
    };
    // A short straight nearer to a stop or an end counts too, at a price: a stretch with no long one does not go without.
    const spots = [...places(window, clear, 1.6).map((c) => ({ ...c, price: 0 })), ...(total > 4 * clear ? places(window * 0.75, clear / 2, 2) : []).map((c) => ({ ...c, price: 24 }))];
    for (let i = 0; i < n; i++) {
      // Spread by distance along the lane, so a long straight does not take them all. The same way along each lane: travelling
      // against each other, that puts one lane's arrows between the other's.
      const want = ((i + 0.35) / n) * total;
      const score = (c: (typeof spots)[number]) => Math.abs(c.d - want) - c.room * 0.5 + c.price;
      const best = spots.filter((c) => Math.abs(c.d - want) <= total / (2 * n) && found.every((f) => dist(f.at, c.at) >= 24)).sort((x, y) => score(x) - score(y))[0];
      if (best) found.push({ way, at: best.at, rotate: best.rotate });
    }
  }
  return found;
}

// A white arrowhead pointing right, `long` x `wide` CSS px, with a rim in its line's colour: the line widens a little around it, so the
// white never touches the map or the halo.
export function addArrow(map: MlMap, id: string, color: string, long: number, wide: number, rim: number) {
  if (map.hasImage(id)) return;
  const k = 4, pad = rim + 1;
  const c = document.createElement("canvas");
  c.width = Math.ceil((long + pad * 2) * k);
  c.height = Math.ceil((wide + pad * 2) * k);
  const g = c.getContext("2d")!;
  g.scale(k, k);
  g.translate(pad, pad);
  g.beginPath();
  g.moveTo(long, wide / 2);
  g.lineTo(0, wide);
  g.lineTo(long * look.notch, wide / 2); // the notch says which end is the tip
  g.lineTo(0, 0);
  g.closePath();
  g.lineJoin = "round";
  g.lineWidth = rim * 2;
  g.strokeStyle = color;
  g.stroke();
  g.fillStyle = look.head;
  g.fill();
  map.addImage(id, g.getImageData(0, 0, c.width, c.height), { pixelRatio: k });
}

/** How far `p` is from the line through `pts`. */
export function distTo(p: Px, pts: Px[]): number {
  // A loop, not Math.min(...): zoomed in, a long drive has more points than one call takes.
  let near = Infinity;
  for (let i = 0; i < pts.length; i++) near = Math.min(near, fromChord(p, pts[i], pts[i + 1] ?? pts[i]));
  return near;
}

export const toPx = (map: MlMap, coords: [number, number][]): Px[] => coords.map((c) => { const p = map.project(c); return [p.x, p.y]; });
export const toLngLat = (map: MlMap, pts: Px[]): [number, number][] => pts.map((p) => { const q = map.unproject(p); return [q.lng, q.lat]; });
