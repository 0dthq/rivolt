// The road-snapping pipeline of the drive map: a recorded GPS trace is cleaned, split on gaps, matched to roads through the same-origin
// Valhalla proxy (/api/maps/valhalla), and the gaps the matcher gave up on are filled with routed segments where it can. Pure data in, data
// out (no map library): both the MapLibre and the older Leaflet maps draw its result. Coordinates are [lat, lon] throughout.
import { decodePolyline } from "../lib/polyline";
import { valhallaBase, ensureConfig } from "../lib/config";
import { cleanTrace, classifySegment, splitRuns, haversine, pathLengthM, retimeWithoutDwell, MAX_SANE_SPEED_MPS } from "../lib/trace";

// SnapPoint is the per-sample shape consumed by the snap pipeline.
// Caller fills in {lat, lon}; t (unix seconds) and s (speed mph) are
// optional and only used to help the matcher / colour the polyline.
// pin: a start or end pin added to the trace. Its time is made up (for the matcher), so no speed is judged by it.
export type SnapPoint = { lat: number; lon: number; t?: number; s?: number; pin?: boolean };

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

type Snapped = { pieces: RoutePart[]; farRun: number };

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
    // OSRM polylines from Valhalla are precision-6. Each matching also gets the input points it was made from.
    const chunks = matchings.map((m) => ({ coords: m.geometry ? decodePolyline(m.geometry, 6) : [], from: -1, to: -1 }));
    tps.forEach((tp, i) => {
      const c = tp ? chunks[tp.matchings_index] : undefined;
      if (!c) return;
      if (c.from < 0) c.from = i;
      c.to = i;
    });
    const valid = chunks.filter((c) => c.coords.length > 1 && c.from >= 0).sort((a, b) => a.from - b.from);
    // A match much longer than the trace it explains has invented a detour (a loop round a block): the recorded line is the better
    // picture, so report no match and the caller draws the raw trace. A trace this short or sparse has no stable ratio to judge by.
    if (trace.length >= MIN_RATIO_POINTS) {
      const matched = valid.reduce((n, c) => n + lengthOf(c.coords), 0);
      const recorded = pathLengthM(trace);
      if (recorded > 0 && matched > recorded * MAX_MATCH_RATIO) return null;
    }
    if (valid.length === 0) return null;
    // Positions no matching covers (the truck was off the roads there) are drawn as recorded, never replaced by a road of our choosing.
    const pieces: RoutePart[] = [];
    let done = 0;
    for (const c of valid) {
      if (c.from > done) pieces.push({ kind: "raw", coords: rawPolyline(trace.slice(done, c.from + 1)) });
      pieces.push({ kind: "matched", coords: c.coords });
      done = Math.max(done, c.to);
    }
    if (done < trace.length - 1) pieces.push({ kind: "raw", coords: rawPolyline(trace.slice(done)) });
    return { pieces, farRun: farRunOf(tps) };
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
// How far a drawn end of a hole may lie from the recorded position it stands for (the matcher moves points this far at most).
const END_NEAR_M = 200;
// A pin farther than this from the nearest recorded position is reached by a faded line only: we do not know the way there.
const PIN_FILL_MAX_M = 2000;

const lengthOf = (c: [number, number][]) => pathLengthM(c.map(([lat, lon]) => ({ lat, lon })));
const apart = (a: [number, number], b: [number, number]) => haversine({ lat: a[0], lon: a[1] }, { lat: b[0], lon: b[1] });

// withHoles puts the drawn pieces in one sequence with an "unfilled" part wherever the line would jump HOLE_M or more (a shorter break
// between two pieces is simply joined): between two pieces, and inside a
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
    const gap = end ? apart(end, p.coords[0]) : 0;
    if (end && gap > JOIN_M) out.push({ kind: gap >= HOLE_M ? "unfilled" : "raw", coords: [end, p.coords[0]] });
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

// The recorded time across the hole between these two places, when the positions there have times.
function secondsAcross(points: SnapPoint[], from: [number, number], to: [number, number]): number | null {
  let best: number | null = null;
  for (let i = 1; i < points.length; i++) {
    const [a, z] = [points[i - 1], points[i]];
    if (a.pin || z.pin || a.t === undefined || z.t === undefined || apart([a.lat, a.lon], from) > END_NEAR_M || apart([z.lat, z.lon], to) > END_NEAR_M) continue;
    if (best === null || z.t - a.t < best) best = z.t - a.t;
  }
  return best;
}

export async function snapToRoads(
  rawPoints: SnapPoint[],
  signal: AbortSignal,
): Promise<SnapPlan | null> {
  // A pin on the first or last recorded position adds nothing, and cleaning would keep the pin and drop the recorded time.
  const same = (a: SnapPoint, b: SnapPoint | undefined) => !!b && !b.pin && a.lat === b.lat && a.lon === b.lon;
  const input = rawPoints.filter((p, i) => !(p.pin && same(p, rawPoints[i === 0 ? 1 : i - 1])));
  let points = cleanTrace(input);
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
    pieces.push(...v.pieces);
  }

  const parts = withHoles(pieces);
  if (parts.length === 0) return null;
  // Close each hole with a road route where one explains it.
  if (valhalla) {
    const fills = await Promise.all(
      parts.map(async (p): Promise<RoutePart> => {
        if (p.kind !== "unfilled") return p;
        const [from, to] = p.coords;
        const atPin = (end: [number, number]) => points.some((q) => q.pin && apart([q.lat, q.lon], end) <= JOIN_M);
        if (apart(from, to) > PIN_FILL_MAX_M && (atPin(from) || atPin(to))) return p;
        const routed = await valhallaRoutePair(from, to, signal);
        if (!routed || lengthOf(routed) > MAX_FILL_RATIO * apart(from, to) + FILL_SLACK_M) return p;
        // Nor a road the truck could not have driven in the time recorded.
        const seconds = secondsAcross(points, from, to);
        if (seconds !== null && lengthOf(routed) > MAX_SANE_SPEED_MPS * seconds + FILL_SLACK_M) return p;
        return { kind: "filled", coords: routed };
      }),
    );
    if (signal.aborted) return null;
    return { parts: fills, filledShare: holeShare(points) };
  }
  return { parts, filledShare: holeShare(points) };
}
