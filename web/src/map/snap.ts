// The road-snapping pipeline of the drive map: a recorded GPS trace is cleaned, split on gaps, matched to roads through the same-origin
// Valhalla proxy (/api/maps/valhalla), and the gaps the matcher gave up on are filled with routed segments where it can. Pure data in, data
// out (no map library): both the MapLibre and the older Leaflet maps draw its result. Coordinates are [lat, lon] throughout.
import { decodePolyline } from "../lib/polyline";
import { valhallaBase, ensureConfig } from "../lib/config";
import { cleanTrace, classifySegment, splitRuns, haversine, pathLengthM, retimeWithoutDwell } from "../lib/trace";

// SnapPoint is the per-sample shape consumed by the snap pipeline.
// Caller fills in {lat, lon}; t (unix seconds) and s (speed mph) are
// optional and only used to help the matcher / colour the polyline.
export type SnapPoint = { lat: number; lon: number; t?: number; s?: number };

// valhallaRoutePair returns a road-routed polyline between two coords
// or null on failure. Used to fill gaps where map-matching gave up
// (between sub-matchings, or across true GPS dropouts) with a path
// that follows actual roads instead of a straight chord.
export async function valhallaRoutePair(
  from: [number, number],
  to: [number, number],
  signal: AbortSignal,
): Promise<[number, number][] | null> {
  const base = valhallaBase();
  if (base === "") return null;
  const body = {
    locations: [
      { lat: from[0], lon: from[1], type: "break" },
      { lat: to[0], lon: to[1], type: "break" },
    ],
    costing: "auto",
    directions_options: { units: "miles" },
  };
  try {
    const r = await fetch(`${base}/route`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      trip?: { legs?: { shape?: string }[] };
    };
    const legs = j.trip?.legs ?? [];
    if (legs.length === 0) return null;
    const out: [number, number][] = [];
    for (let i = 0; i < legs.length; i++) {
      const seg = decodePolyline(legs[i].shape, 6);
      if (i > 0 && seg.length > 0) seg.shift();
      out.push(...seg);
    }
    return out.length > 1 ? out : null;
  } catch {
    return null;
  }
}

// valhallaSnap calls /trace_route with walk_or_snap in OSRM-compatible
// response format. Returns an ordered list of snapped sub-segments
// plus dashed gap connectors for the input ranges Valhalla couldn't
// match continuously. Walk_or_snap routinely splits a noisy trace
// into 2+ `matchings` — the previous Valhalla-native response shape
// surfaced only the longest match in `trip` and buried the rest in
// `alternates`, which we'd silently drop. OSRM format gives us the
// `tracepoints` array (one entry per input shape point) mapping each
// input point to its matching index, which is how we know where the
// matcher gave up.
const MAX_MATCH_RATIO = 1.35;
const MIN_RATIO_POINTS = 10;

// A run of this many input points in a row that the matcher moved further than FAR_SNAP_M is a side-street detour: at a slow turn
// the 100 m search radius lets it pick a loop through the neighbouring streets, which the whole-trace ratio guard cannot see.
// A retry with the tighter radius keeps the match on the road the car was on.
const FAR_SNAP_M = 40;
const FAR_RUN_POINTS = 3;
const SEARCH_RADIUS_M = 100;
const RETRY_RADIUS_M = 50;

type Snapped = { chunks: [number, number][][]; farRun: number };

// farRunOf is the longest run of consecutive tracepoints the matcher placed more than FAR_SNAP_M from their input point.
export function farRunOf(tps: ({ distance?: number } | null)[]): number {
  let best = 0;
  let run = 0;
  for (const tp of tps) {
    if (tp && typeof tp.distance === "number" && tp.distance > FAR_SNAP_M) {
      run++;
      if (run > best) best = run;
    } else {
      run = 0;
    }
  }
  return best;
}

async function valhallaSnap(
  pts: SnapPoint[],
  signal: AbortSignal,
): Promise<Snapped | null> {
  const first = await valhallaSnapAt(pts, signal, SEARCH_RADIUS_M);
  if (!first) return null;
  if (first.farRun < FAR_RUN_POINTS) return first;
  const retry = await valhallaSnapAt(pts, signal, RETRY_RADIUS_M);
  return retry && retry.farRun < first.farRun ? retry : first;
}

async function valhallaSnapAt(
  pts: SnapPoint[],
  signal: AbortSignal,
  searchRadius: number,
): Promise<Snapped | null> {
  const base = valhallaBase();
  if (base === "" || pts.length < 2) return null;
  const MAX_TRACE = 1500;
  let trace = pts;
  if (trace.length > MAX_TRACE) {
    const step = Math.ceil(trace.length / MAX_TRACE);
    trace = trace.filter((_, i) => i % step === 0);
    if (trace[trace.length - 1] !== pts[pts.length - 1]) {
      trace.push(pts[pts.length - 1]);
    }
  }
  // The matcher gets the trace on a time axis without the stops' dwell, see retimeWithoutDwell.
  trace = retimeWithoutDwell(trace);
  const body = {
    shape: trace.map((p) =>
      Number.isFinite(p.t)
        ? { lat: p.lat, lon: p.lon, time: p.t as number }
        : { lat: p.lat, lon: p.lon },
    ),
    costing: "auto",
    shape_match: "walk_or_snap",
    trace_options: { search_radius: searchRadius, gps_accuracy: 25 },
    format: "osrm",
  };
  try {
    const r = await fetch(`${base}/trace_route`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!r.ok) return null;
    const j = (await r.json()) as {
      code?: string;
      matchings?: { geometry?: string; confidence?: number }[];
      tracepoints?: ({ matchings_index: number; distance?: number } | null)[];
    };
    const matchings = j.matchings ?? [];
    const tps = j.tracepoints ?? [];
    if (matchings.length === 0) return null;
    // OSRM polylines from Valhalla are precision-6.
    const chunks: [number, number][][] = matchings.map((m) =>
      m.geometry ? decodePolyline(m.geometry, 6) : [],
    );
    const valid = chunks.filter((c) => c.length > 1);
    // A match much longer than the trace it explains has invented a detour (a loop round a block): the recorded line is the better
    // picture, so report no match and the caller draws the raw trace. A trace this short or sparse has no stable ratio to judge by.
    if (trace.length >= MIN_RATIO_POINTS) {
      const matched = valid.reduce((n, c) => n + pathLengthM(c.map(([lat, lon]) => ({ lat, lon }))), 0);
      const recorded = pathLengthM(trace);
      if (recorded > 0 && matched > recorded * MAX_MATCH_RATIO) return null;
    }
    return valid.length > 0 ? { chunks: valid, farRun: farRunOf(tps) } : null;
  } catch {
    return null;
  }
}

// A part of the drawn route, in drive order. "matched" and "raw" are the recorded drive; "filled" is a hole (no positions for 500 m or
// more) closed with a road route, drawn like the rest; "unfilled" is a hole no road route explains, a straight line the map draws faded.
export type RoutePart = { coords: [number, number][]; kind: "matched" | "raw" | "filled" | "unfilled" };
export type SnapPlan = {
  parts: RoutePart[];
  // The share of the recorded trace's length that lies in holes (no position for HOLE_M or more), 0 to 1.
  filledShare: number;
};

type LatLon = [number, number];

// Where on the line the point comes closest at or after segment `from`: the segment, the point there, and how far along the line it is.
function onLine(line: LatLon[], p: LatLon, from: number) {
  const k = Math.cos((p[0] * Math.PI) / 180);
  let best = { seg: from, at: line[from], along: 0, off: Infinity };
  let run = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [a, z] = [line[i], line[i + 1]];
    const len = apart(a, z);
    if (i >= from) {
      const dy = z[0] - a[0];
      const dx = (z[1] - a[1]) * k;
      const f = dx || dy ? Math.min(1, Math.max(0, ((p[1] - a[1]) * k * dx + (p[0] - a[0]) * dy) / (dx * dx + dy * dy))) : 0;
      const at: LatLon = [a[0] + f * dy, a[1] + f * (z[1] - a[1])];
      const off = apart(at, p);
      if (off < best.off) best = { seg: i, at, along: run + f * len, off };
    }
    run += len;
  }
  return best;
}

// cutDetours breaks a matched line wherever it crosses a hole by a road far longer than the straight line: the matcher bridges short
// holes itself, and where the truck was off the roads (or on a way the map does not have) it can only invent one. The hole then goes
// through the same road route and length check as any other.
function cutDetours(line: LatLon[], holes: [LatLon, LatLon][]): LatLon[][] {
  const out: LatLon[][] = [];
  let rest = line;
  for (const [a, z] of holes) {
    if (rest.length < 2) break;
    const from = onLine(rest, a, 0);
    const to = onLine(rest, z, from.seg);
    if (from.off > SEARCH_RADIUS_M || to.off > SEARCH_RADIUS_M) continue;
    if (to.along - from.along <= MAX_FILL_RATIO * apart(a, z) + FILL_SLACK_M) continue;
    out.push([...rest.slice(0, from.seg + 1), from.at]);
    rest = [to.at, ...rest.slice(to.seg + 1)];
  }
  out.push(rest);
  return out;
}

// Render the raw GPS chord polyline for a segment we don't want to
// trust the matcher with — parking-lot maneuvers, sub-200m drives,
// trace-too-short cases. The raw trace IS the actual recorded path,
// snapping only adds hallucination.
export function rawPolyline(seg: SnapPoint[]): [number, number][] {
  return seg.map((p) => [p.lat, p.lon]);
}

// A step this long between two drawn points is a hole. Below it the two are simply joined.
const HOLE_M = 500;
// Ends of neighbouring parts closer than this are one point.
const JOIN_M = 20;
// A road route much longer than the straight line across the hole went somewhere the truck may not have: draw the hole as unknown.
const MAX_FILL_RATIO = 2.5;
const FILL_SLACK_M = 200;

const lengthOf = (c: [number, number][]) => pathLengthM(c.map(([lat, lon]) => ({ lat, lon })));
const apart = (a: [number, number], b: [number, number]) => haversine({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });

// withHoles puts the drawn pieces in one sequence with an "unfilled" part wherever the line would jump: between two pieces, and inside a
// raw piece whose points are HOLE_M or more apart (a matched piece follows roads, so its long straight stretches are real).
export function withHoles(pieces: RoutePart[]): RoutePart[] {
  const cut: RoutePart[] = [];
  for (const p of pieces) {
    if (p.kind !== "raw") {
      cut.push(p);
      continue;
    }
    let run: [number, number][] = [p.coords[0]];
    for (let i = 1; i < p.coords.length; i++) {
      if (apart(p.coords[i - 1], p.coords[i]) >= HOLE_M) {
        cut.push({ kind: "raw", coords: run });
        run = [];
      }
      run.push(p.coords[i]);
    }
    cut.push({ kind: "raw", coords: run });
  }
  const out: RoutePart[] = [];
  let end: [number, number] | null = null;
  for (const p of cut) {
    if (p.coords.length === 0) continue;
    if (end && apart(end, p.coords[0]) > JOIN_M) out.push({ kind: "unfilled", coords: [end, p.coords[0]] });
    if (p.coords.length > 1) out.push(p);
    end = p.coords[p.coords.length - 1];
  }
  return out;
}

// holeShare is how much of the recorded trace's length lies in holes: steps of HOLE_M or more between two positions.
export function holeShare(points: { lat: number; lon: number }[]): number {
  let holes = 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const m = haversine(points[i - 1], points[i]);
    total += m;
    if (m >= HOLE_M) holes += m;
  }
  return total > 0 ? holes / total : 0;
}

export async function snapToRoads(
  rawPoints: SnapPoint[],
  signal: AbortSignal,
): Promise<SnapPlan | null> {
  let points = cleanTrace(rawPoints);
  // Fallback to the unfiltered raw points when cleaning leaves too
  // little to work with — a sparsely-sampled drive should still
  // render a polyline rather than nothing at all.
  if (points.length < 2) {
    points = rawPoints.filter(
      (p) => Number.isFinite(p.lat) && Number.isFinite(p.lon),
    );
    if (points.length < 2) return null;
  }
  await ensureConfig();
  if (signal.aborted) return null;
  const valhalla = valhallaBase() !== "";

  const pieces: RoutePart[] = [];
  for (const seg of splitRuns(points)) {
    if (signal.aborted) return null;
    const v = valhalla && classifySegment(seg) !== "trivial" ? await valhallaSnap(seg, signal) : null;
    if (signal.aborted) return null;
    if (!v) {
      // Too little to match, or the match failed: the recorded points.
      pieces.push({ kind: "raw", coords: rawPolyline(seg) });
      continue;
    }
    // The first matching may not start at the run's first point, and the last may not end at its last: keep those ends, so the
    // whole recorded trace stays on the map.
    const TAIL_TOLERANCE_M = 200;
    const chunks = v.chunks;
    const head: [number, number] = [seg[0].lat, seg[0].lon];
    const last = chunks[chunks.length - 1];
    const tail: [number, number] = [seg[seg.length - 1].lat, seg[seg.length - 1].lon];
    if (apart(head, chunks[0][0]) > TAIL_TOLERANCE_M) pieces.push({ kind: "raw", coords: [head] });
    const holes: [LatLon, LatLon][] = [];
    for (let i = 1; i < seg.length; i++) {
      const step: [LatLon, LatLon] = [[seg[i - 1].lat, seg[i - 1].lon], [seg[i].lat, seg[i].lon]];
      if (apart(...step) >= HOLE_M) holes.push(step);
    }
    for (const c of chunks.flatMap((c) => cutDetours(c, holes))) pieces.push({ kind: "matched", coords: c });
    if (apart(last[last.length - 1], tail) > TAIL_TOLERANCE_M) pieces.push({ kind: "raw", coords: [tail] });
  }

  const parts = withHoles(pieces);
  if (parts.length === 0) return null;
  // Close each hole with a road route where one explains it.
  if (valhalla) {
    const fills = await Promise.all(
      parts.map(async (p): Promise<RoutePart> => {
        if (p.kind !== "unfilled") return p;
        const [from, to] = p.coords;
        const routed = await valhallaRoutePair(from, to, signal);
        if (!routed || lengthOf(routed) > MAX_FILL_RATIO * apart(from, to) + FILL_SLACK_M) return p;
        return { kind: "filled", coords: routed };
      }),
    );
    if (signal.aborted) return null;
    return { parts: fills, filledShare: holeShare(points) };
  }
  return { parts, filledShare: holeShare(points) };
}
