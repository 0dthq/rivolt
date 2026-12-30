// The way there and the way back drawn as two lanes: each line sits to the right of its own direction of travel, so one road
// driven both ways reads as two lines, with arrowheads on straight stretches saying which way each runs. Lanes are built in screen
// pixels, so they join at the trip's ends and the arrows keep their spacing at any zoom.
import type { Map as MlMap } from "maplibre-gl";

export type Way = "out" | "back" | "";
export const WAY_LIGHT = { out: "#047857", back: "#2563eb" } as const;
export const WAY_DARK = { out: "#34d399", back: "#60a5fa" } as const;

// Widths and offsets in CSS px, on the overview map and on the shared card's map.
export const LOOK = { line: 3.2, casing: 5.2, offset: 6.5, arrowLong: 12, arrowWide: 8, card: { line: 6, casing: 9, offset: 11, arrowLong: 23, arrowWide: 15 } };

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
function unhook(p: Px[]): Px[] {
  const q = p.slice();
  const turn = (a: Px, b: Px, c: Px) => { const d = Math.atan2(c[1] - b[1], c[0] - b[0]) - Math.atan2(b[1] - a[1], b[0] - a[0]); return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); };
  while (q.length > 2 && dist(q[0], q[1]) < 14 && turn(q[0], q[1], q[2]) > 0.8) q.shift();
  while (q.length > 2 && dist(q[q.length - 1], q[q.length - 2]) < 14 && turn(q[q.length - 3], q[q.length - 2], q[q.length - 1]) > 0.8) q.pop();
  return q;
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

export type Ends = [[number, number], [number, number]]; // where a leg starts and ends, [lon, lat]
type Leg = { way: Way; pts: Px[]; ends?: Ends };
const metres = (a: [number, number], b: [number, number]) => Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 111_195;
// Two legs meet when one ends where the next starts, on the ground: a stretch cut out for privacy can be a few px on a small picture.
const meets = (a: Leg, b: Leg) => (a.ends && b.ends ? metres(a.ends[1], b.ends[0]) < 100 : dist(a.pts[a.pts.length - 1], b.pts[0]) < 1);

// lanes moves each leg `offset` px to the right of its travel, easing to nothing over the first and last `taper` px of its way. Legs of one
// way that meet are offset as one line, so there is no break where one drive ends and the next begins; legs with ground between them stay
// apart (a cut-off stretch is never joined). A leg that is neither way keeps its own line.
export function lanes(legs: Leg[], offset: number, taper = 28): Px[][] {
  const out = legs.map((l) => l.pts);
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
        let q = unhook(simplify(legs[i].pts, 1.2));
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
      const normal = (k: number): Px => { const d = dist(p[k], p[k + 1]) || 1; return [-(p[k + 1][1] - p[k][1]) / d, (p[k + 1][0] - p[k][0]) / d]; };
      const moved = p.map((q, k) => {
        // The normal over a few px each side, so a wiggle in the road does not fold the lane.
        const a = normal(Math.max(0, k - 2)), m0 = normal(Math.max(0, k - 1)), b = normal(Math.min(p.length - 2, k)), d = normal(Math.min(p.length - 2, k + 1));
        let x = a[0] + m0[0] + b[0] + d[0], y = a[1] + m0[1] + b[1] + d[1];
        const m = Math.hypot(x, y);
        if (m < 0.4) [x, y] = b; else { x /= m; y /= m; }
        const miter = Math.min(1.5, 1 / Math.max(0.3, x * b[0] + y * b[1]));
        const at = before + s[k], t = Math.max(0, Math.min(1, at / taper, (total - at) / taper));
        const o = offset * miter * t * t * (3 - 2 * t);
        return [q[0] + x * o, q[1] + y * o] as Px;
      });
      // Back into its drives, each keeping its own line to press.
      const { starts } = built[c];
      chains[c].forEach((i, k) => { out[i] = unloop(moved.slice(starts[k], k + 1 < starts.length ? starts[k + 1] + 1 : undefined)); });
      before += s[s.length - 1];
    });
  }
  return out;
}

export type Arrow = { way: "out" | "back"; at: Px; rotate: number };

// placeArrows puts two or three arrows on each way: only where `window` px of the lane run straight (the heading is that stretch's), none
// within `clear` px of a dot or of the lane's ends, and never two close together.
export function placeArrows(legs: { way: Way; pts: Px[] }[], avoid: Px[], window = 24, clear = 28): Arrow[] {
  const found: Arrow[] = [];
  for (const way of ["out", "back"] as const) {
    const p = legs.filter((l) => l.way === way).flatMap((l) => l.pts);
    if (p.length < 2) continue;
    const s = lengthsOf(p), total = s[s.length - 1];
    const at = (d: number): Px => {
      let k = 1, high = p.length - 1;
      while (k < high) { const mid = (k + high) >> 1; if (s[mid] < d) k = mid + 1; else high = mid; }
      const t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0;
      return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * t, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * t];
    };
    const straight: { d: number; at: Px; rotate: number; room: number }[] = [];
    const step = Math.max(3, total / 4000); // a few thousand places to look at, however far the map is zoomed in
    for (let d = Math.max(window / 2, clear); d <= total - Math.max(window / 2, clear); d += step) {
      const a = at(d - window / 2), b = at(d + window / 2), mid = at(d);
      if (dist(a, b) < window * 0.97) continue;
      let bent = false;
      for (let e = d - window / 2; e <= d + window / 2; e += 3) if (fromChord(at(e), a, b) > 1.6) bent = true;
      if (bent || [p[0], p[p.length - 1], ...avoid].some((q) => dist(mid, q) < clear)) continue;
      // How far the same heading holds around it, up to 40 px each way: a long straight is the better place.
      let room = 0;
      while (room < 40 && d - room - 4 >= 0 && d + room + 4 <= total && fromChord(mid, at(d - room - 4), at(d + room + 4)) <= 2) room += 4;
      straight.push({ d, at: mid, rotate: (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI, room });
    }
    const n = total > 520 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      // Spread over the places that are straight, the same way along each lane: travelling against each other, that puts one
      // lane's arrows between the other's.
      const want = ((i + 0.2) / n) * straight.length, span = straight.length / (2.2 * n);
      const best = straight.map((c, k) => ({ c, k }))
        .filter(({ c, k }) => Math.abs(k - want) <= span && found.every((f) => dist(f.at, c.at) >= 36))
        .sort((x, y) => Math.abs(x.k - want) * step - x.c.room * 2.5 - (Math.abs(y.k - want) * step - y.c.room * 2.5))[0]?.c;
      if (best) found.push({ way, at: best.at, rotate: best.rotate });
    }
  }
  return found;
}

// An arrowhead pointing right, `long` x `wide` CSS px, in the line's colour with an edge in the map's background colour, to sit on the line.
export function addArrow(map: MlMap, id: string, color: string, edge: string, long: number, wide: number) {
  if (map.hasImage(id)) return;
  const k = 4, pad = 2;
  const c = document.createElement("canvas");
  c.width = Math.ceil((long + pad * 2) * k);
  c.height = Math.ceil((wide + pad * 2) * k);
  const g = c.getContext("2d")!;
  g.scale(k, k);
  g.translate(pad, pad);
  g.lineJoin = "round";
  g.beginPath();
  g.moveTo(long, wide / 2);
  g.lineTo(0, wide);
  g.lineTo(long * 0.28, wide / 2); // the notch says which end is the tip
  g.lineTo(0, 0);
  g.closePath();
  g.strokeStyle = edge;
  g.lineWidth = 2.4;
  g.stroke();
  g.fillStyle = color;
  g.fill();
  map.addImage(id, g.getImageData(0, 0, c.width, c.height), { pixelRatio: k });
}

export const toPx = (map: MlMap, coords: [number, number][]): Px[] => coords.map((c) => { const p = map.project(c); return [p.x, p.y]; });
export const toLngLat = (map: MlMap, pts: Px[]): [number, number][] => pts.map((p) => { const q = map.unproject(p); return [q.lng, q.lat]; });
