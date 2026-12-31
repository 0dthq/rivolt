// A single drive that ends where it began has a way there and a way back, though nothing was parked between them (a school run). This says
// where it turned, so the drive map can draw it like a merged round trip. The iPhone's drive map follows the same rule.
export const LOOP = {
  endM: 250, // ends this near its start (the server's home radius, what a round trip is judged by)
  minM: 1609, // and is longer than a mile
  step: 25, // the track is read at this spacing
  near: 30, // the way back is on the same road within this distance, running the other way
  sharedM: 400, // with less road than this driven both ways it is a loop: one line, not two lanes
  apexM: 150, // points this near the farthest one (or 3 % of it) all count as where it may have turned
};

type Pt = { lat: number; lon: number };
/** `turn` is the index of the point the way back starts from; null for a loop with no road shared. */
export type Split = { turn: number | null };

export function loopSplit(points: Pt[]): Split | null {
  const at = points.flatMap((p, i) => (Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat !== 0 || p.lon !== 0) ? [i] : []));
  if (at.length < 3) return null;
  const home = points[at[0]];
  const kx = Math.cos((home.lat * Math.PI) / 180) * 111_195;
  const xy = at.map((i) => [(points[i].lon - home.lon) * kx, (points[i].lat - home.lat) * 111_195] as const);
  if (Math.hypot(...xy[xy.length - 1]) > LOOP.endM) return null;

  // The track every `step` metres (a straight road keeps few points of its own), each with the recorded point it came after.
  const q: { x: number; y: number; i: number; m: number }[] = [{ x: 0, y: 0, i: 0, m: 0 }];
  let length = 0;
  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1], [bx, by] = xy[i], d = Math.hypot(bx - ax, by - ay);
    length += d;
    const n = Math.max(1, Math.ceil(d / LOOP.step));
    for (let k = 1; k <= n; k++) q.push({ x: ax + ((bx - ax) * k) / n, y: ay + ((by - ay) * k) / n, i: k === n ? i : i - 1, m: d / n });
  }
  const far = xy.reduce((most, [x, y]) => Math.max(most, Math.hypot(x, y)), 0);
  if (length <= LOOP.minM || far <= LOOP.endM) return null;

  // For each place, the last later place on the same road running the other way: a turn between the two has that road on both its halves.
  const head = q.map((_, k) => {
    const a = q[Math.max(0, k - 1)], b = q[Math.min(q.length - 1, k + 1)], d = Math.hypot(b.x - a.x, b.y - a.y);
    return d ? [(b.x - a.x) / d, (b.y - a.y) / d] : [0, 0];
  });
  const cells = new Map<string, number[]>();
  const cell = (x: number, y: number) => `${Math.floor(x / LOOP.near)},${Math.floor(y / LOOP.near)}`;
  q.forEach((p, k) => { const c = cell(p.x, p.y); cells.set(c, [...(cells.get(c) ?? []), k]); });
  const change = new Array<number>(q.length + 1).fill(0);
  q.forEach((p, k) => {
    let last = -1;
    for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const j of cells.get(cell(p.x + dx * LOOP.near, p.y + dy * LOOP.near)) ?? []) {
      if (j > last && j > k && Math.hypot(q[j].x - p.x, q[j].y - p.y) <= LOOP.near && head[j][0] * head[k][0] + head[j][1] * head[k][1] < -0.7) last = j;
    }
    if (last > k + 1) { change[k + 1] += p.m; change[last] -= p.m; }
  });
  const shared: number[] = []; // metres of road on both halves, for a turn at each place
  change.reduce((sum, c, k) => (shared[k] = sum + c), 0);

  // The turn is the recorded point farthest from the start; of several about as far, the one with the most road on both halves.
  const reach = far - Math.max(LOOP.apexM, far * 0.03);
  let turn = -1, best = -1, dist = -1;
  q.forEach((p, k) => {
    const [x, y] = xy[p.i], d = Math.hypot(x, y);
    if (d < reach || (k > 0 && q[k - 1].i === p.i) || p.i === 0 || p.i === xy.length - 1) return;
    if (shared[k] > best || (shared[k] === best && d > dist)) [turn, best, dist] = [p.i, shared[k], d];
  });
  if (turn < 0) return null;
  return { turn: best >= LOOP.sharedM ? at[turn] : null };
}
