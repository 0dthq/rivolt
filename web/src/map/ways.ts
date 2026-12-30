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
function densify(p: Px[], step: number): Px[] {
  const out: Px[] = [p[0]];
  for (let i = 1; i < p.length; i++) {
    const n = Math.max(1, Math.ceil(dist(p[i - 1], p[i]) / step));
    for (let k = 1; k <= n; k++) out.push([p[i - 1][0] + ((p[i][0] - p[i - 1][0]) * k) / n, p[i - 1][1] + ((p[i][1] - p[i - 1][1]) * k) / n]);
  }
  return out;
}
function cross(a: Px, b: Px, c: Px, d: Px): Px | null {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1], den = rx * sy - ry * sx;
  if (!den) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / den, u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [a[0] + t * rx, a[1] + t * ry] : null;
}
// The inner side of a tight bend folds over itself: cut the little loops out.
function unloop(p: Px[]): Px[] {
  const q = p.slice();
  for (let i = 0; i < q.length - 3; i++)
    for (let j = Math.min(q.length - 2, i + 16); j > i + 1; j--) {
      const x = cross(q[i], q[i + 1], q[j], q[j + 1]);
      if (x) { q.splice(i + 1, j - i, x); break; }
    }
  return q;
}

// lanes moves each leg `offset` px to the right of its travel, easing to nothing over the first and last `taper` px of its way. Legs of one
// way that meet are offset as one line, so there is no break where one drive ends and the next begins; legs with ground between them stay
// apart (a cut-off stretch is never joined). A leg that is neither way keeps its own line.
export function lanes(legs: { way: Way; pts: Px[] }[], offset: number, taper = 28): Px[][] {
  const out = legs.map((l) => l.pts);
  for (const way of ["out", "back"] as const) {
    const chains: number[][] = [];
    legs.forEach((l, i) => {
      if (l.way !== way || l.pts.length < 2) return;
      const last = chains[chains.length - 1];
      const prev = last && legs[last[last.length - 1]].pts;
      if (prev && dist(prev[prev.length - 1], l.pts[0]) < 8) last.push(i);
      else chains.push([i]);
    });
    // Each drive is unhooked before they are chained: the turn into a charger and out again would otherwise bend the lane at the stop.
    const centres = chains.map((c) => densify(simplify(c.flatMap((i) => unhook(simplify(legs[i].pts, 1.2))), 1.2), 4));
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
      // Back into its drives, each keeping its own line to press: cut where the next one starts.
      let from = 0;
      chains[c].forEach((i, k) => {
        let to = moved.length - 1;
        if (k + 1 < chains[c].length) {
          const next = legs[chains[c][k + 1]].pts[0];
          for (let j = to = from; j < p.length; j++) if (dist(p[j], next) < dist(p[to], next)) to = j;
        }
        out[i] = unloop(moved.slice(from, to + 1));
        from = to;
      });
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
      let k = 1;
      while (k < p.length - 1 && s[k] < d) k++;
      const t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0;
      return [p[k - 1][0] + (p[k][0] - p[k - 1][0]) * t, p[k - 1][1] + (p[k][1] - p[k - 1][1]) * t];
    };
    const straight: { d: number; at: Px; rotate: number; room: number }[] = [];
    for (let d = Math.max(window / 2, clear); d <= total - Math.max(window / 2, clear); d += 3) {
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
        .sort((x, y) => Math.abs(x.k - want) * 3 - x.c.room * 2.5 - (Math.abs(y.k - want) * 3 - y.c.room * 2.5))[0]?.c;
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
