// DrivesOverviewMap draws every drive's route on one MapLibre map. A drive with a stored polyline (the live recorder) shows its real GPS trace;
// a legacy one (ElectraFi import) starts as a straight start→end line and is replaced by a road-snapped route from Valhalla, a few at a time.
// Routes are one GeoJSON line layer (with a wide invisible one to hover and click), the start (green) and end (rose) dots a circle layer.
import { useEffect, useMemo, useRef } from "react";
import type { GeoJSONSource } from "maplibre-gl";
import { ensureConfig, valhallaBase } from "../lib/config";
import { displayTimeZone } from "../lib/format";
import { decodePolyline } from "../lib/polyline";
import { MI_PER_KM, usePreferences } from "../lib/preferences";
import { chipLegend } from "./controls";
import { loadMapLibre } from "./loader";
import { mountBaseMap } from "./mount";
import { watchDrawn } from "./drawn";
import { reserveLabelRoom } from "./pills";
import { valhallaRoutePair } from "./snap";
import { addArrow, lanes, LOOK, placeArrows, toLngLat, toPx, distTo, WAY_DARK, WAY_LIGHT, type Ends, type Way } from "./ways";
import { MapUnavailable } from "./Unavailable";
import { webglAvailable } from "./webgl";

const ROUTE_CONCURRENCY = 20;
// A drive line: wide enough to read on a real basemap, with round caps; on the light map a thin casing in the page colour keeps overlapping
// drives apart.
const ROUTE_WIDTH = 2.5;
const ROUTE_OPACITY = 0.85;
const LIGHT_CASING = "#F6F7FA";
const LINES = "rivolt-drives";
const ENDS = "rivolt-drive-ends";
const ARROWS = "rivolt-way-arrows";

// routeOverview fetches a road-snapped start→end geometry for a drive without a stored polyline: two coordinates, no GPS trace. Null when
// Valhalla is not wired or the call fails, so the caller keeps the straight line.
async function routeOverview(sLat: number, sLon: number, eLat: number, eLon: number, signal: AbortSignal): Promise<[number, number][] | null> {
  await ensureConfig();
  if (signal.aborted) return null;
  if (valhallaBase() === "") return null;
  return valhallaRoutePair([sLat, sLon], [eLat, eLon], signal);
}

// The charging stops of a trip, drawn instead of the drives' start and end dots.
export type TripStop = { id: string; lat: number; lon: number; tip: string };
const STOP_COLOR = "#f59e0b";

export function DrivesOverviewMap({
  drives,
  onSelect,
  height = 360,
  stops,
  onStop,
  legend,
}: {
  stops?: TripStop[];
  onStop?: (id: string) => void;
  // Shown bottom-left; use with drives that carry a color.
  legend?: { color: string; light?: string; label: string }[];
  drives: {
    ID: string;
    StartLat: number;
    StartLon: number;
    EndLat: number;
    EndLon: number;
    StartedAt: string;
    DistanceMi: number;
    RoutePolyline?: string;
    // The line's color; the usual green when absent.
    color?: string;
    // The way there or back, when the trip has both.
    way?: Way;
  }[];
  onSelect?: (id: string) => void;
  height?: number;
}) {
  const supported = useMemo(() => webglAvailable(), []);
  const { distanceUnit } = usePreferences();
  const ref = useRef<HTMLDivElement | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;
  const sig = distanceUnit + drives.map((d) => d.ID + (d.color ?? "")).join("|") + (stops ? `#${stops.map((s) => s.id).join("|")}` : "");

  useEffect(() => {
    if (!supported || !ref.current) return;
    const el = ref.current;
    const valid = drives.filter(
      (d) =>
        Number.isFinite(d.StartLat) && Number.isFinite(d.StartLon) && Number.isFinite(d.EndLat) && Number.isFinite(d.EndLon) &&
        (d.StartLat !== 0 || d.StartLon !== 0) && (d.EndLat !== 0 || d.EndLon !== 0),
    );
    if (valid.length === 0) return;

    let alive = true;
    const ac = new AbortController();
    const cleanups: (() => void)[] = [() => { alive = false; ac.abort(); }];
    (async () => {
      const [ml] = await Promise.all([loadMapLibre(), ensureConfig()]);
      if (!alive || !el.isConnected) return;
      const m = mountBaseMap(ml, el, { center: [valid[0].StartLon, valid[0].StartLat], zoom: 4 });
      const { map } = m;
      cleanups.push(() => m.dispose());

      type Line = { type: "Feature"; geometry: { type: "LineString"; coordinates: [number, number][] }; properties: { id: string; color?: string; way?: Way } };
      const lines: Line[] = [];
      const ends: GeoJSON.Feature[] = [];
      const tips = new Map<string, string>();
      const needsRoute: { d: (typeof valid)[0]; line: Line }[] = [];
      const all: [number, number][] = [];
      for (const d of valid) {
        const start: [number, number] = [d.StartLat, d.StartLon];
        const end: [number, number] = [d.EndLat, d.EndLon];
        const trace = decodePolyline(d.RoutePolyline);
        const path: [number, number][] = trace.length >= 2 ? trace : [start, end];
        for (const p of path) all.push(p);
        const when = new Date(d.StartedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() });
        tips.set(d.ID, `<div style="font:11px/1.3 ui-sans-serif,system-ui"><div style="color:#34d399;font-weight:600">${(distanceUnit === "mi" ? d.DistanceMi : d.DistanceMi / MI_PER_KM).toFixed(1)} ${distanceUnit}</div><div style="color:#a3a3a3">${when}</div></div>`);
        const line: Line = { type: "Feature", geometry: { type: "LineString", coordinates: path.map(([la, lo]) => [lo, la] as [number, number]) }, properties: { id: d.ID, ...(d.color ? { color: d.color } : {}), ...(d.way ? { way: d.way } : {}) } };
        lines.push(line);
        if (!stops) ends.push(
          { type: "Feature", geometry: { type: "Point", coordinates: [d.StartLon, d.StartLat] }, properties: { id: d.ID, color: "#10b981" } },
          { type: "Feature", geometry: { type: "Point", coordinates: [d.EndLon, d.EndLat] }, properties: { id: d.ID, color: "#f43f5e" } },
        );
        if (trace.length < 2) needsRoute.push({ d, line });
      }
      for (const s of stops ?? []) {
        if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon) || (s.lat === 0 && s.lon === 0)) continue;
        all.push([s.lat, s.lon]);
        const tip = document.createElement("div");
        tip.style.cssText = "font:11px/1.3 ui-sans-serif,system-ui;color:#d4d4d4";
        tip.textContent = s.tip;
        tips.set(s.id, tip.outerHTML);
        ends.push({ type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] }, properties: { id: s.id, stop: true, color: STOP_COLOR } });
      }
      const twoWay = valid.some((d) => d.way);
      // Two ways: the drawn lines are lanes worked out on screen, and the arrows sit on their straight stretches.
      const laid = () => {
        const legs = lines.map((l) => ({ way: l.properties.way ?? ("" as Way), pts: toPx(map, l.geometry.coordinates), ends: [l.geometry.coordinates[0], l.geometry.coordinates[l.geometry.coordinates.length - 1]] as Ends }));
        const moved = lanes(legs, LOOK.offset);
        return { features: lines.map((l, i) => (legs[i].way ? { ...l, geometry: { ...l.geometry, coordinates: toLngLat(map, moved[i]) } } : l)), legs: legs.map((l, i) => ({ way: l.way, pts: moved[i] })) };
      };
      let shown = lines; // what is on the map now: a tap is matched against it
      const lineData = () => ({ type: "FeatureCollection" as const, features: (shown = twoWay ? laid().features : lines) });
      const layWays = () => {
        const src = map.getSource(LINES) as GeoJSONSource | undefined, arrows = map.getSource(ARROWS) as GeoJSONSource | undefined;
        if (!twoWay || !src || !arrows) return;
        const { features, legs } = laid();
        src.setData({ type: "FeatureCollection", features: (shown = features) } as never);
        const dots = toPx(map, endData.features.map((f) => (f.geometry as GeoJSON.Point).coordinates as [number, number]));
        arrows.setData({ type: "FeatureCollection", features: placeArrows(legs, dots).map((a) => ({ type: "Feature" as const, properties: { way: a.way, rotate: a.rotate }, geometry: { type: "Point" as const, coordinates: toLngLat(map, [a.at])[0] } })) });
      };
      map.on("zoomend", () => layWays());
      const endData = { type: "FeatureCollection" as const, features: ends };

      const card = legend ? chipLegend(legend) : null;
      if (card) map.addControl(card, "bottom-left");
      const drawn = watchDrawn(map, el, "rivolt-drives-line");
      cleanups.push(drawn.stop);
      m.onStyle((flavor) => {
        card?.refresh(flavor);
        if (!map.getSource(LINES)) map.addSource(LINES, { type: "geojson", data: lineData() as never });
        else (map.getSource(LINES) as GeoJSONSource).setData(lineData() as never);
        if (!map.getSource(ENDS)) map.addSource(ENDS, { type: "geojson", data: endData as never });
        if (!map.getLayer("rivolt-drives-hit")) {
          const round = { "line-cap": "round", "line-join": "round" } as const;
          map.addLayer({ id: "rivolt-drives-hit", type: "line", source: LINES, paint: { "line-width": 12, "line-opacity": 0 } });
          map.addLayer({ id: "rivolt-drives-casing", type: "line", source: LINES, layout: round, paint: { "line-color": LIGHT_CASING, "line-width": ROUTE_WIDTH + 2, "line-opacity": flavor === "light" ? 0.9 : 0 } });
          map.addLayer({ id: "rivolt-drives-line", type: "line", source: LINES, layout: round, paint: { "line-color": "#34d399", "line-width": ROUTE_WIDTH, "line-opacity": flavor === "light" ? 1 : ROUTE_OPACITY } });
          if (valid.some((d) => d.color)) map.setPaintProperty("rivolt-drives-line", "line-color", ["coalesce", ["get", "color"], "#34d399"]);
          map.addLayer({ id: "rivolt-drives-ends", type: "circle", source: ENDS, paint: { "circle-radius": 5, "circle-color": ["get", "color"], "circle-stroke-color": "#0a0a0a", "circle-stroke-width": 1.5 } });
        }
        if (twoWay) {
          const ink = flavor === "light" ? WAY_LIGHT : WAY_DARK;
          map.setPaintProperty("rivolt-drives-casing", "line-width", LOOK.casing);
          map.setPaintProperty("rivolt-drives-line", "line-width", LOOK.line);
          map.setPaintProperty("rivolt-drives-line", "line-opacity", 1); // see-through lanes darken where they meet
          map.setPaintProperty("rivolt-drives-line", "line-color", ["match", ["coalesce", ["get", "way"], ""], "out", ink.out, "back", ink.back, ["coalesce", ["get", "color"], "#34d399"]]);
          for (const way of ["out", "back"] as const) addArrow(map, `rivolt-arrow-${way}-${flavor}`, ink[way], LOOK.arrowLong, LOOK.arrowWide, LOOK.rim);
          if (!map.getSource(ARROWS)) map.addSource(ARROWS, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          if (map.getLayer(ARROWS)) map.removeLayer(ARROWS);
          map.addLayer({ id: ARROWS, type: "symbol", source: ARROWS, layout: { "icon-image": ["concat", "rivolt-arrow-", ["get", "way"], `-${flavor}`], "icon-rotate": ["get", "rotate"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } }, "rivolt-drives-ends");
          layWays();
        }
        reserveLabelRoom(map, ENDS, "rivolt-drive-ends-room", 16);
        drawn.markDrawn();
      });

      const tip = new ml.Popup({ closeButton: false, closeOnClick: false, offset: 12, className: "rivolt-tip", maxWidth: "260px" });
      for (const layer of ["rivolt-drives-hit", "rivolt-drives-ends"]) {
        // The two lanes lie inside one press area, so the first feature is only the one drawn last: take the nearest.
        const under = (e: { point: { x: number; y: number }; features?: { properties: Record<string, unknown> | null }[] }) => {
          const found = e.features ?? [];
          if (!twoWay || layer !== "rivolt-drives-hit" || found.length < 2) return found[0]?.properties;
          const away = (f: (typeof found)[number]) => {
            const line = shown.find((l) => l.properties.id === f.properties?.id);
            return line ? distTo([e.point.x, e.point.y], toPx(map, line.geometry.coordinates)) : Infinity;
          };
          return found.reduce((best, f) => (away(f) < away(best) ? f : best)).properties;
        };
        map.on("mousemove", layer, (e) => {
          const id = under(e)?.id;
          if (id == null) return;
          map.getCanvas().style.cursor = "pointer";
          const html = tips.get(String(id));
          if (html) tip.setLngLat(e.lngLat).setHTML(html).addTo(map);
        });
        map.on("mouseleave", layer, () => { map.getCanvas().style.cursor = ""; tip.remove(); });
        map.on("click", layer, (e) => {
          const p = under(e);
          if (p?.id == null) return;
          // A stop lies on a line: the click is for the stop, not also for the drive under it.
          if (p.stop) onStopRef.current?.(String(p.id));
          else if (!stops || layer === "rivolt-drives-ends" || map.queryRenderedFeatures(e.point, { layers: ["rivolt-drives-ends"] }).length === 0) onSelectRef.current?.(String(p.id));
        });
      }
      cleanups.push(() => tip.remove());

      const lons = all.map((p) => p[1]), lats = all.map((p) => p[0]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: { top: 48, left: 48, right: 48, bottom: Math.max(64, ((card as { el?: HTMLElement } | null)?.el?.offsetHeight ?? 0) + 36) }, maxZoom: 11, animate: false });

      // Replace the straight placeholders with road-snapped routes, ROUTE_CONCURRENCY at a time; one redraw per frame however many arrive.
      if (needsRoute.length > 0) {
        let raf = 0;
        const redraw = () => {
          raf = 0;
          const src = map.getSource(LINES) as GeoJSONSource | undefined;
          if (alive && src) src.setData(lineData() as never);
          if (alive) layWays();
        };
        cleanups.push(() => { if (raf) cancelAnimationFrame(raf); });
        const queue = [...needsRoute];
        const worker = async () => {
          while (queue.length > 0 && !ac.signal.aborted) {
            const item = queue.shift()!;
            const routed = await routeOverview(item.d.StartLat, item.d.StartLon, item.d.EndLat, item.d.EndLon, ac.signal);
            if (routed && routed.length >= 2 && !ac.signal.aborted) {
              item.line.geometry.coordinates = routed.map(([la, lo]) => [lo, la] as [number, number]);
              if (!raf) raf = requestAnimationFrame(redraw);
            }
          }
        };
        void Promise.all(Array.from({ length: Math.min(ROUTE_CONCURRENCY, needsRoute.length) }, worker));
      }
    })().catch((err) => console.warn("map failed to start:", err instanceof Error ? err.message : err));
    return () => { for (const c of cleanups.reverse()) c(); };
    // The map is rebuilt only when the visible set changes (sig), not on every parent render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, sig]);

  if (!supported) return <MapUnavailable height={height} note="The list beside it is unaffected." />;
  return <div ref={ref} className="rounded-lg overflow-hidden border border-neutral-800" style={{ height }} />;
}
