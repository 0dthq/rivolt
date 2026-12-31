// A single drive that ends where it began has a way there and a way back, though nothing was parked between them (a school run). This says
// where it turned, so the drive map can draw it like a merged round trip. The iPhone's drive map follows the same rule.
export const LOOP = {
  endM: 250, // ends this near its start (the server's home radius, what a round trip is judged by)
  minM: 1609, // and is longer than a mile
  step: 20, // the track is read at places at least this far apart, so fixes wandering about a stopped truck are one place
  cell: 12, // and each cell this size counts once, however often it is passed
  near: 30, // the way back is on the same road within this distance, running the other way
  sharedM: 400, // with less road than this driven both ways it is a loop: one line, not two lanes
  apexM: 150, // points this near the farthest one (or 3 % of it) all count as where it may have turned
};

type Pt = { lat: number; lon: number };
/** `turn` is the index of the point the way back starts from; null for a loop with no road shared. */
export type Split = { turn: number | null };

/** `open`: a track still under way (Live), which need not be back at its start yet. */
export function loopSplit(points: Pt[], open = false): Split | null {
  const at = points.flatMap((p, i) => (Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat !== 0 || p.lon !== 0) ? [i] : []));
  if (at.length < 3) return null;
  const home = points[at[0]];
  const kx = Math.cos((home.lat * Math.PI) / 180) * 111_195;
  const xy = at.map((i) => [(points[i].lon - home.lon) * kx, (points[i].lat - home.lat) * 111_195] as const);
  if (!open && Math.hypot(...xy[xy.length - 1]) > LOOP.endM) return null;

  // The track as places `step` apart; `seen[r]` is the last place when recorded point r was reached.
  const q = [{ x: 0, y: 0, m: 0 }];
  const seen = [0];
  const visited = new Set<string>();
  let length = 0;
  for (let i = 1; i < xy.length; i++) {
    const [ax, ay] = xy[i - 1], [bx, by] = xy[i], d = Math.hypot(bx - ax, by - ay);
    length += d;
    const n = Math.max(1, Math.ceil(d / 5));
    for (let k = 1; k <= n; k++) {
      const x = ax + ((bx - ax) * k) / n, y = ay + ((by - ay) * k) / n, last = q[q.length - 1], m = Math.hypot(x - last.x, y - last.y);
      if (m < LOOP.step) continue;
      const c = `${Math.floor(x / LOOP.cell)},${Math.floor(y / LOOP.cell)}`;
      q.push({ x, y, m: visited.has(c) ? 0 : m });
      visited.add(c);
    }
    seen.push(q.length - 1);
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
  for (let r = 1; r < xy.length - 1; r++) {
    const d = Math.hypot(...xy[r]), road = shared[seen[r]];
    if (d >= reach && (road > best || (road === best && d > dist))) [turn, best, dist] = [r, road, d];
  }
  if (turn < 0) return null;
  return { turn: best >= LOOP.sharedM ? at[turn] : null };
}
