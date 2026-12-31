// The drive map's route for a merged round trip, or a single drive back to where it began (loopSplit.ts): each leg its own line in the lane of its way (ways.ts, the trip page's look), still coloured by
// the map's own gradient, with arrows saying which way each runs. Lanes are laid in screen pixels, so layWayRoute runs again after every zoom.
import type { GeoJSONSource, Map as MLMap } from "maplibre-gl";
import { addArrow, distTo, lanes, LOOK, placeArrows, toLngLat, toPx, type Ends, type Px, type Way } from "./ways";
import { clearRanges, colorAtProgress, gapProgress, gradientExpr, type LatLng } from "./route";

export type WayLeg = {
  way: Way;
  track: LatLng[];
  // A line-gradient's [progress, colour, ...] stops along this leg.
  stops: (number | string)[];
  // Dropouts on this leg: cleared from the line and drawn faded in the colour the leg has there.
  gaps: { from: LatLng; to: LatLng }[];
};

const LIGHT_CASING = "#F6F7FA";
const ARROWS = "rivolt-way-arrows";
const FILLS = "rivolt-way-fills";
// The first leg's line carries the single route's id, which the drawn watch looks for.
const lineId = (i: number) => (i === 0 ? "rivolt-track-main" : `rivolt-way-line-${i}`);
const sourceId = (i: number) => `rivolt-way-${i}`;

type Line = { type: "Feature"; geometry: { type: "LineString"; coordinates: [number, number][] }; properties: Record<string, string> };
const line = (coordinates: [number, number][], properties: Record<string, string> = {}): Line => ({ type: "Feature", geometry: { type: "LineString", coordinates }, properties });
const collection = (features: object[]) => ({ type: "FeatureCollection" as const, features });

// The stretch of `p` between two shares of its length, cut at exactly those places (a straight road keeps few points of its own).
function slice(p: Px[], from: number, to: number): Px[] {
  const s = [0];
  for (let i = 1; i < p.length; i++) s.push(s[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  const total = s[s.length - 1];
  const at = (d: number): Px => {
    const i = Math.max(1, s.findIndex((x) => x >= d));
    const t = s[i] > s[i - 1] ? (d - s[i - 1]) / (s[i] - s[i - 1]) : 0;
    return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t];
  };
  const [a, b] = [from * total, to * total];
  return [at(a), ...p.filter((_, i) => s[i] > a && s[i] < b), at(b)];
}

// The share along `p` of its point nearest `q`.
function shareAt(p: Px[], q: Px): number {
  let total = 0, at = 0, near = Infinity;
  for (let i = 0; i < p.length; i++) {
    if (i) total += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
    const d = Math.hypot(p[i][0] - q[0], p[i][1] - q[1]);
    if (d < near) { near = d; at = total; }
  }
  return total ? at / total : 0;
}

/** Puts the legs' layers on the map (again, after a style change or new data) and returns the lanes in screen pixels, leg for leg. */
export function layWayRoute(map: MLMap, legs: WayLeg[], avoid: LatLng[], flavor: "dark" | "light", beforeId?: string): Px[][] {
  const lonlat = legs.map((l) => l.track.map(([la, lo]) => [lo, la] as [number, number]));
  const moved = lanes(legs.map((l, i) => ({ way: l.way, pts: toPx(map, lonlat[i]), ends: [lonlat[i][0], lonlat[i][lonlat[i].length - 1]] as Ends })), legs.length > 1 ? LOOK.offset : 0); // one line alone stays on its road
  const ranges = legs.map((l) => (l.gaps.length ? gapProgress(l.track, l.gaps) : []));
  const faded = legs.flatMap((l, i) => ranges[i].map(([a, b]) => ({ pts: slice(moved[i], a, b), color: colorAtProgress(l.stops, (a + b) / 2) }))).filter((f) => f.pts.length > 1);
  const fills = faded.map((f) => line(toLngLat(map, f.pts), { color: f.color }));
  const arrows = placeArrows(moved.map((pts, i) => ({ way: legs[i].way, pts })), toPx(map, avoid.map(([la, lo]) => [lo, la] as [number, number])), undefined, undefined, faded.map((f) => f.pts)).map((a) => {
    // The rim takes the colour of the line under it.
    let leg = 0, near = Infinity;
    moved.forEach((pts, i) => {
      if (legs[i].way !== a.way) return;
      const d = distTo(a.at, pts);
      if (d < near) { near = d; leg = i; }
    });
    const color = colorAtProgress(legs[leg].stops, shareAt(moved[leg], a.at));
    const image = `rivolt-arrow-${color}`;
    addArrow(map, image, color, LOOK.arrowLong, LOOK.arrowWide, LOOK.rim);
    return { type: "Feature" as const, properties: { image, rotate: a.rotate }, geometry: { type: "Point" as const, coordinates: toLngLat(map, [a.at])[0] } };
  });

  const put = (id: string, data: object, extra: object = {}) => {
    const source = map.getSource(id) as GeoJSONSource | undefined;
    if (source) source.setData(data as never);
    else map.addSource(id, { type: "geojson", data: data as never, ...extra });
  };
  moved.forEach((pts, i) => put(sourceId(i), collection([line(toLngLat(map, pts))]), { lineMetrics: true }));
  put(FILLS, collection(fills));
  put(ARROWS, collection(arrows));

  const round = { "line-cap": "round", "line-join": "round" } as const;
  const casing = flavor === "light" ? LIGHT_CASING : "rgba(0,0,0,0)";
  legs.forEach((l, i) => {
    const stops = ranges[i].length ? clearRanges(l.stops, ranges[i]) : l.stops;
    const under = ranges[i].length ? clearRanges([0, casing, 1, casing], ranges[i]) : [0, casing, 1, casing];
    const casingId = `rivolt-way-casing-${i}`;
    if (!map.getLayer(lineId(i))) {
      map.addLayer({ id: casingId, type: "line", source: sourceId(i), layout: round, paint: { "line-width": LOOK.casing, "line-gradient": gradientExpr(under), "line-opacity": 0.9 } }, beforeId);
      map.addLayer({ id: lineId(i), type: "line", source: sourceId(i), layout: round, paint: { "line-width": LOOK.line, "line-gradient": gradientExpr(stops) } }, beforeId);
    } else {
      map.setPaintProperty(casingId, "line-gradient", gradientExpr(under));
      map.setPaintProperty(lineId(i), "line-gradient", gradientExpr(stops));
    }
  });
  if (!map.getLayer(FILLS)) map.addLayer({ id: FILLS, type: "line", source: FILLS, layout: round, paint: { "line-width": LOOK.line, "line-color": ["get", "color"], "line-opacity": 0.35 } }, beforeId);
  if (!map.getLayer(ARROWS)) map.addLayer({ id: ARROWS, type: "symbol", source: ARROWS, layout: { "icon-image": ["get", "image"], "icon-rotate": ["get", "rotate"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } });
  return moved;
}
