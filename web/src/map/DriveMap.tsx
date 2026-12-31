// DriveMap draws one drive's route on the self-hosted MapLibre basemap: the recorded GPS trace first, replaced by the road-snapped route when
// the Valhalla proxy returns it; one smooth gradient coloured by speed, efficiency or elevation (scaled to the drive's own 5th to 95th
// percentile; a mode shows only when the drive has the values), start and end pins with time pills, the chart-scrub dot and its readout,
// hover-to-time, a legend card and the GPS staleness badge. MapLibre, its worker and the PMTiles reader load as their own chunk when this mounts (loader.ts). Without WebGL it says
// the map is unavailable and leaves the rest of the page standing.
import { useEffect, useMemo, useRef } from "react";
import type { Map as MLMap, Marker } from "maplibre-gl";
import { ensureConfig, tilesPMTilesURL, valhallaBase } from "../lib/config";
import { appMapFlavor, onAppMapFlavor } from "../lib/mapTheme";
import { loadMapLibre } from "./loader";
import { webglAvailable } from "./webgl";
import { styleFor } from "./base";
import { followContextLoss } from "./contextLoss";
import { MapUnavailable, TILES_UNAVAILABLE_TEXT } from "./Unavailable";
import { BASEMAP_ATTRIBUTION, type MapFlavor } from "./style";
import { boundsOf, firstLabelLayer, gapProgress, setDriveGradient, setDriveRoute, type LatLng } from "./route";
import { snapToRoads, type SnapPoint } from "./snap";
import { layWayRoute, type WayLeg } from "./wayRoute";
import { fillFromOtherWay } from "./wayFill";
import { distTo, type Px } from "./ways";
import { displayTimeZone } from "../lib/format";
import { localUnits } from "../lib/preferences";
import { cumulativeMiles, formatValue, bridgeValues, gradientStops, percentileRange, RAMPS, seriesFor, type Mode, type Sample } from "./metrics";
import { type Box, type PillSpec, measurePill, pillBox, pillSide, placeClearPill, placePills, placeStopPill, setPills, startPillText } from "./pills";
import { watchDrawn } from "./drawn";
import { cursorElement, flavorControl, foldCredits, modeLegend, pinElement, readoutElement, stalenessBadge, stopElement, tilesNotice } from "./controls";

// alt (metres), soc (battery percent) and odo (odometer, miles) feed the Elevation and Efficiency modes; without them those modes are hidden.
// leg is the index into `ways` of a merged round trip's leg the point belongs to.
type Point = { lat: number; lon: number; t?: number; s?: number; alt?: number; soc?: number; odo?: number; leg?: number };

export function DriveMap({
  points,
  start,
  end,
  height = 320,
  cursorTime,
  onCursorChange,
  fixAgeSeconds,
  packKWh,
  stops,
  onFilledShare,
  ways,
}: {
  points: Point[];
  start?: Point;
  end?: Point;
  height?: number;
  // Controlled cursor in unix seconds: an accent dot sits on the sample nearest this time (the chart hover).
  cursorTime?: number | null;
  // Fires with the time of the sample nearest the pointer, when the pointer is within 28 px of the route, and null on leaving.
  onCursorChange?: (t: number | null) => void;
  // Worst GNSS fix age across the drive's samples (seconds); at 5 minutes or more a "GPS fix N min stale" badge shows.
  fixAgeSeconds?: number | null;
  // The pack's size in kWh, for the Efficiency mode (battery change against distance); without it that mode is hidden.
  packKWh?: number;
  // Round-trip stops between legs: a pin with its label ("Parked 13 min"). Memoise: a new array rebuilds the map.
  stops?: { lat: number; lon: number; label: string }[];
  // The share of the drawn route that stands for no recorded position (filled from roads, or unknown), once the road match is in; 0 before.
  onFilledShare?: (share: number) => void;
  // A merged round trip's legs, or a single loop drive's halves, there or back: each is drawn in its way's lane with arrows (points carry `leg`). Memoise: a new array rebuilds the map.
  ways?: ("out" | "back")[];
}) {
  const onFilledShareRef = useRef(onFilledShare);
  onFilledShareRef.current = onFilledShare;
  const supported = useMemo(() => webglAvailable(), []);
  const ref = useRef<HTMLDivElement | null>(null);
  // Where the legend card goes on a phone: directly under the map.
  const dockRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MLMap | null>(null);
  // The timestamped samples (with their index into the drive's samples), and the readout text for sample i in the active mode.
  const timedRef = useRef<(Required<Pick<Point, "lat" | "lon" | "t">> & { i: number })[]>([]);
  const readoutRef = useRef<((i: number) => string) | null>(null);
  const readoutMarkerRef = useRef<Marker | null>(null);
  const onCursorChangeRef = useRef(onCursorChange);
  onCursorChangeRef.current = onCursorChange;
  const cursorRef = useRef<Marker | null>(null);

  useEffect(() => {
    if (!supported || !ref.current) return;
    const el = ref.current;
    const valid = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon) && (p.lat !== 0 || p.lon !== 0));
    // The most recent drive often has no end telemetry yet, so the caller's start/end fallback can be NaN: validate before it reaches the map.
    const finite = (p?: Point): Point | undefined => (p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? p : undefined);
    const startPt = finite(start);
    const endPt = finite(end);
    const fallback: Point | undefined = startPt ?? endPt ?? valid[0];
    if (valid.length === 0 && !fallback) return;

    const lineStart: Point | undefined = startPt ?? valid[0];
    const lineEnd: Point | undefined = endPt ?? valid[valid.length - 1];
    // A drive that starts and ends in the same spot (within ~50 m) shows one pin.
    const sameSpot = !!lineStart && !!lineEnd && Math.abs(lineStart.lat - lineEnd.lat) < 0.0005 && Math.abs(lineStart.lon - lineEnd.lon) < 0.0005;

    // The trace, extended out to the parked start/end when we have them, so the route connects to its pins.
    const latlngs: LatLng[] = [];
    const speeds: (number | undefined)[] = [];
    if (startPt) { latlngs.push([startPt.lat, startPt.lon]); speeds.push(0); }
    for (const p of valid) { latlngs.push([p.lat, p.lon]); speeds.push(p.s); }
    if (endPt && !sameSpot) { latlngs.push([endPt.lat, endPt.lon]); speeds.push(0); }
    // One frozen fix for the whole drive: no route to draw, and fitting zero-extent bounds is meaningless, so centre on the point.
    const SPREAD_EPS = 1e-4; // ~11 m
    const hasSpread = latlngs.some(([la, lo]) => Math.abs(la - latlngs[0][0]) > SPREAD_EPS || Math.abs(lo - latlngs[0][1]) > SPREAD_EPS);

    onFilledShareRef.current?.(0);
    let alive = true;
    const ac = new AbortController();
    const cleanups: (() => void)[] = [];
    cleanups.push(() => { alive = false; ac.abort(); });

    (async () => {
      const [ml] = await Promise.all([loadMapLibre(), ensureConfig()]);
      if (!alive || !el.isConnected) return;

      let flavor: MapFlavor = appMapFlavor();
      const tiles = tilesPMTilesURL().startsWith("/");
      const centre = fallback ?? valid[0];
      const map = new ml.Map({
        container: el,
        style: styleFor(flavor),
        center: [centre.lon, centre.lat],
        zoom: 13,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
        fadeDuration: 150,
      });
      mapRef.current = map;
      el.setAttribute("data-flavor", flavor);
      map.touchZoomRotate.disableRotation();
      // Click to enable the wheel; leaving the map disables it again, so the page keeps scrolling over the map.
      map.scrollZoom.disable();
      map.on("click", () => map.scrollZoom.enable());
      map.on("mouseout", () => map.scrollZoom.disable());
      // A terrain or label tile the server does not hold is a 404: the map draws without it, quietly.
      map.on("error", (e) => {
        const err = (e as unknown as { error?: { status?: number; message?: string } }).error;
        if (err?.status !== 404) console.warn("map:", err?.message ?? "error");
      });

      map.addControl(new ml.NavigationControl({ showCompass: false }), "top-left");
      map.addControl(new ml.AttributionControl({ compact: true, customAttribution: BASEMAP_ATTRIBUTION }), "bottom-right");
      // The credits (the terrain line is long) start folded to the (i), at any width: unfolded they cover the legend and the route (map.css).
      foldCredits(el);
      if (!tiles) map.addControl(tilesNotice(TILES_UNAVAILABLE_TEXT), "bottom-left");

      // The D/L picker: a temporary override of the basemap that the app theme resets.
      let styleReady = false;
      const picker = flavorControl(flavor, (f) => setFlavor(f));
      const setFlavor = (f: MapFlavor) => {
        if (f === flavor) return;
        flavor = f;
        el.setAttribute("data-flavor", f);
        styleReady = false;
        picker.refresh(f);
        if (!context.lost) map.setStyle(styleFor(f));
      };
      // ---- the colour modes: which the drive supports, the active one, and the gradient it paints
      const samples: Sample[] = valid.map((p) => ({ lat: p.lat, lon: p.lon, t: p.t, s: p.s, alt: p.alt, soc: p.soc, odo: p.odo }));
      const { series, modes } = seriesFor(samples, packKWh);
      const dist = localUnits().distanceUnit;
      let mode: Mode = modes[0] ?? "speed";
      // The track the gradient runs along, and for each of its vertices the index of the sample whose value colours it.
      let track: LatLng[] = latlngs;
      let trackIdx: number[] = [...(startPt ? [0] : []), ...valid.map((_, i) => i), ...(endPt && !sameSpot ? [Math.max(0, valid.length - 1)] : [])];
      // Vertices inside a filled hole: no sample of their own, their colour is bridged from the hole's ends.
      let trackBare: boolean[] = [];
      let trackCum = cumulativeMiles(track.map(([lat, lon]) => ({ lat, lon })));
      let gaps: { from: LatLng; to: LatLng }[] = [];
      // A round trip's lanes: each leg's own track, its end pins included, with what colours it.
      const first = startPt ? 1 : 0;
      let lanesOf: (Omit<WayLeg, "stops"> & { leg: number; idx: number[]; bare: boolean[] })[] = (ways ?? []).flatMap((way, leg) => {
        const at = valid.flatMap((p, i) => (p.leg === leg ? [i] : []));
        if (at.length === 0) return [];
        const head = !!startPt && at[0] === 0, tail = !!endPt && !sameSpot && at[at.length - 1] === valid.length - 1;
        const own = latlngs.slice(first + at[0], first + at[at.length - 1] + 1);
        return [{ way, leg, gaps: [], track: [...(head ? [latlngs[0]] : []), ...own, ...(tail ? [latlngs[latlngs.length - 1]] : [])], idx: [...(head ? [at[0]] : []), ...at, ...(tail ? [at[at.length - 1]] : [])], bare: [] }];
      });
      if (lanesOf.length < Math.min(2, ways?.length ?? 2) || !hasSpread || lanesOf.some((l) => l.track.length < 2)) lanesOf = [];
      // The lanes as last laid: in screen px for placing the labels, and as places for hover, which must hold after a drag.
      let laid: Px[][] = [];
      let laidAt: [number, number][][] = [];
      const cumOf = (t: LatLng[]) => cumulativeMiles(t.map(([lat, lon]) => ({ lat, lon })));
      const pins: LatLng[] = [lineStart, lineEnd, ...(stops ?? [])].flatMap((p) => (p ? [[p.lat, p.lon] as LatLng] : []));
      // What the labels cover, as points an arrow keeps away from.
      let covered: LatLng[] = [];
      const drawLanes = () => {
        const vals = series[mode];
        const ramp = RAMPS[flavor][mode];
        const flat = RAMPS[flavor].speed[1];
        const range = vals ? percentileRange(vals) : null;
        laid = layWayRoute(map, lanesOf.map((l) => {
          const cum = cumOf(l.track);
          return { ...l, stops: vals && range ? gradientStops(cum, bridgeValues(cum, l.idx.map((i) => vals[i]), l.bare), range[0], range[1], ramp) : [0, flat, 1, flat] };
        }), [...pins, ...covered], flavor, firstLabelLayer(map));
        laidAt = laid.map((pts) => pts.map((p) => { const q = map.unproject(p); return [q.lng, q.lat]; }));
      };
      const gradient = () => {
        const vals = series[mode];
        if (!vals) {
          const c = RAMPS[flavor].speed[1];
          return { stops: [0, c, 1, c] as (number | string)[], lo: 0, hi: 0, ramp: RAMPS[flavor].speed };
        }
        const [lo, hi] = percentileRange(vals);
        const ramp = RAMPS[flavor][mode];
        return { stops: gradientStops(trackCum, bridgeValues(trackCum, trackIdx.map((i) => vals[i]), trackBare), lo, hi, ramp), lo, hi, ramp };
      };
      // On a phone the D/L picker is part of the legend card (ux), so no separate control covers a label; with no card it stays a control.
      const phone = el.clientWidth < 520;
      const legend = modes.length > 0
        ? modeLegend(modes, (m) => { mode = m; applyMode(); }, { mode, flavor, ramp: RAMPS[flavor][mode], lo: "", hi: "" }, phone ? (f) => setFlavor(f) : undefined)
        : undefined;
      const refreshLegend = () => {
        const g = gradient();
        legend?.update({ mode, flavor, ramp: g.ramp, lo: formatValue(mode, g.lo, dist), hi: formatValue(mode, g.hi, dist) });
      };
      const applyMode = () => {
        refreshLegend();
        if (!styleReady) return;
        if (gaps.length > 0 || lanesOf.length > 0) draw();
        else setDriveGradient(map, gradient().stops);
      };
      if (!(phone && legend)) map.addControl(picker, "top-right");
      cleanups.push(onAppMapFlavor((f) => { setFlavor(f); }));
      // On a phone the legend card sits under the map, not over it (the route keeps the whole map); on a wide map it stays a corner control.
      const dock = dockRef.current;
      if (legend && phone && dock) {
        const node = legend.onAdd(map);
        dock.appendChild(node);
        cleanups.push(() => { legend.onRemove(map); node.remove(); });
      } else if (legend) map.addControl(legend, "bottom-left");
      if (typeof fixAgeSeconds === "number" && Number.isFinite(fixAgeSeconds) && fixAgeSeconds >= 5 * 60) map.addControl(stalenessBadge(fixAgeSeconds), "top-right");

      // What to keep framed: the raw trace first, the snapped route once it arrives; every resize refits to it.
      let fitBox = hasSpread ? boundsOf(latlngs) : null;

      // ---- the Start / End pills: map symbols (so the basemap's labels yield to them), on the side of each pin with more room
      const timeOf = (t: number | undefined) =>
        Number.isFinite(t) ? new Date((t as number) * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", timeZone: displayTimeZone() }) : "";
      const firstT = valid.find((p) => Number.isFinite(p.t))?.t;
      const lastT = [...valid].reverse().find((p) => Number.isFinite(p.t))?.t;
      let pillKey = "";
      const updatePills = (force = false) => {
        if (!styleReady || !lineStart || !(Number.isFinite(firstT) || Number.isFinite(lastT))) return;
        const sLL: [number, number] = [lineStart.lon, lineStart.lat];
        const eLL: [number, number] | null = lineEnd && !sameSpot ? [lineEnd.lon, lineEnd.lat] : null;
        const sides = placePills(map, sLL, eLL);
        const specs: PillSpec[] = [{ id: "start", text: startPillText(sameSpot, timeOf(firstT), timeOf(lastT)), lngLat: sLL, small: true, ...sides.start }];
        if (eLL) specs.push({ id: "end", text: timeOf(lastT), lngLat: eLL, small: true, ...sides.end });
        const view = { w: el.clientWidth, h: el.clientHeight };
        const placed = (stops ?? []).filter((st) => Number.isFinite(st.lat) && Number.isFinite(st.lon) && (st.lat !== 0 || st.lon !== 0));
        const dot = (ll: [number, number]): Box => { const p = map.project(ll); return { x0: p.x - 11, y0: p.y - 11, x1: p.x + 11, y1: p.y + 11 }; };
        const taken: Box[] = [];
        // With lanes drawn every label looks for a side of its dot no line runs on, so all the dots are known first.
        if (laid.length > 0) taken.push(...specs.map((sp) => dot(sp.lngLat)), ...placed.map((st) => dot([st.lon, st.lat])));
        for (const sp of specs) {
          const p = map.project(sp.lngLat);
          const sz = measurePill(sp.text);
          if (sz && laid.length > 0) Object.assign(sp, placeClearPill(p, sz, taken, view, laid));
          else taken.push(dot(sp.lngLat));
          if (sz) taken.push(pillBox(p, sp.anchor, sp.offset, sz));
        }
        // A round trip's stops ("Parked 13 min"): pills like the time pills, each on the first side that clears the pins and the other pills.
        placed.forEach((st, i) => {
          const ll: [number, number] = [st.lon, st.lat];
          const p = map.project(ll);
          const sz = measurePill(st.label, true);
          const at = !sz ? null : laid.length > 0 ? placeClearPill(p, sz, taken, view, laid) : placeStopPill(p, sz, pillSide(map, ll), taken, view);
          if (!sz || !at) return;
          taken.push(pillBox(p, at.anchor, at.offset, sz), dot(ll));
          specs.push({ id: `stop-${i}`, text: st.label, lngLat: ll, dot: "#f59e0b", ...at });
        });
        if (laid.length > 0) covered = taken.flatMap((b) => Array.from({ length: Math.ceil((b.x1 - b.x0) / 12) + 1 }, (_, i) => {
          const q = map.unproject([Math.min(b.x1, b.x0 + i * 12), (b.y0 + b.y1) / 2]);
          return [q.lat, q.lng] as LatLng;
        }));
        const key = JSON.stringify([specs.map((x) => [x.id, x.text, x.anchor, x.offset]), flavor, firstT, lastT]);
        if (!force && key === pillKey) return;
        pillKey = key;
        setPills(map, specs, flavor);
      };
      // Lanes first (the labels need to know where they run), then the labels, then the arrows again, clear of the labels.
      const relane = () => { drawLanes(); updatePills(); drawLanes(); };
      const fit = () => {
        if (!fitBox || !(el.clientWidth > 0 && el.clientHeight > 0)) return;
        // Keep the route's end clear of the legend card: its height, its lift above the credits, and room for the pin.
        const card = el.querySelector<HTMLElement>(".rivolt-legend");
        const lift = card ? card.offsetHeight + (parseFloat(getComputedStyle(card).marginBottom) || 0) + 28 : 0;
        const bottom = Math.max(el.clientWidth < 520 ? 64 : 44, lift);
        map.fitBounds(fitBox, { padding: { top: 44, left: 56, right: 72, bottom }, animate: false, maxZoom: 17 });
        if (styleReady && lanesOf.length > 0) relane();
        else updatePills();
      };

      // The style (re)loads on creation and on every flavour change; the route layers and pills go back each time.
      // Not map.isStyleLoaded(): that is false while any source is loading a tile, which dropped route updates made in that time.
      const draw = () => {
        const g = gradient();
        if (lanesOf.length > 0) drawLanes();
        else setDriveRoute(map, { track: hasSpread ? track : [], stops: g.stops, gaps, gapRanges: gaps.length > 0 ? gapProgress(track, gaps) : undefined }, flavor, firstLabelLayer(map));
        refreshLegend();
        updatePills(true);
        if (lanesOf.length > 0) drawLanes(); // again: the arrows keep off the labels just placed
        drawn.markDrawn();
      };
      const drawn = watchDrawn(map, el, "rivolt-track-main");
      cleanups.push(drawn.stop);
      const context = followContextLoss(map, () => flavor, () => { styleReady = false; });
      map.on("style.load", () => { if (context.lost) return; styleReady = true; draw(); });
      map.on("zoomend", () => { if (styleReady && lanesOf.length > 0) relane(); });

      if (!hasSpread && latlngs.length > 0) map.jumpTo({ center: [latlngs[0][1], latlngs[0][0]], zoom: 16 });

      const markers: Marker[] = [];
      if (lineStart) markers.push(new ml.Marker({ element: pinElement("#10b981", sameSpot ? "Start / End" : "Start") }).setLngLat([lineStart.lon, lineStart.lat]).addTo(map));
      if (lineEnd && !sameSpot) markers.push(new ml.Marker({ element: pinElement("#f43f5e", "End") }).setLngLat([lineEnd.lon, lineEnd.lat]).addTo(map));
      for (const s of stops ?? []) {
        if (Number.isFinite(s.lat) && Number.isFinite(s.lon) && (s.lat !== 0 || s.lon !== 0)) markers.push(new ml.Marker({ element: stopElement(s.label) }).setLngLat([s.lon, s.lat]).addTo(map));
      }
      cleanups.push(() => markers.forEach((m) => m.remove()));

      // Hover to time: the nearest timestamped sample within 28 px of the pointer.
      const timed = valid.flatMap((p, i) => (Number.isFinite(p.t) ? [{ lat: p.lat, lon: p.lon, t: p.t as number, i, leg: p.leg }] : []));
      timedRef.current = timed;
      // The readout beside the scrub dot: the time and the active mode's value at that sample.
      readoutRef.current = (i) => {
        const v = series[mode]?.[i];
        const when = timeOf(valid[i]?.t);
        return [when, v != null ? formatValue(mode, v, dist) : ""].filter(Boolean).join(" · ");
      };
      cleanups.push(() => { readoutRef.current = null; });
      if (timed.length > 0) {
        const HOVER_PX = 28;
        map.on("mousemove", (ev) => {
          const cb = onCursorChangeRef.current;
          if (!cb) return;
          let bestI = -1;
          let bestD2 = HOVER_PX * HOVER_PX;
          // Two lanes a few px apart: ask only the leg of the lane under the pointer, not the other way's same spot.
          let under: number | undefined, near = Infinity;
          laidAt.forEach((lane, n) => {
            const d = distTo([ev.point.x, ev.point.y], lane.map((ll): Px => { const q = map.project(ll); return [q.x, q.y]; }));
            if (d < near) { near = d; under = lanesOf[n].leg; }
          });
          for (let i = 0; i < timed.length; i++) {
            if (under !== undefined && timed[i].leg !== under) continue;
            const q = map.project([timed[i].lon, timed[i].lat]);
            const dx = q.x - ev.point.x;
            const dy = q.y - ev.point.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; bestI = i; }
          }
          if (bestI >= 0) cb(timed[bestI].t);
        });
        map.on("mouseout", () => onCursorChangeRef.current?.(null));
      }

      // Best effort: replace the raw trace with the road-snapped route from Valhalla; keep the raw one on failure.
      const synthT = (t: number | undefined, d: number) => (Number.isFinite(t) ? (t as number) + d : undefined);
      const tracePoints: SnapPoint[] = [
        ...(startPt ? [{ ...startPt, t: synthT(firstT, -60), pin: true }] : []),
        ...valid,
        ...(endPt && !sameSpot ? [{ ...endPt, t: synthT(lastT, 60), pin: true }] : []),
      ];
      // One line: the parts follow each other, and a filled hole takes its colours from the samples at its ends.
      const matched = (plan: NonNullable<Awaited<ReturnType<typeof snapToRoads>>>, among: number[]) => {
        const t2: LatLng[] = [];
        const idx: number[] = [];
        const bare: boolean[] = [];
        const near = among.map((i) => valid[i]);
        for (const { coords, kind } of plan.parts) {
          for (const [n, [lat, lon]] of coords.entries()) {
            const prev = t2[t2.length - 1];
            if (prev && prev[0] === lat && prev[1] === lon) continue;
            t2.push([lat, lon]);
            idx.push(among[nearestIndex(near, lat, lon)]);
            bare.push(kind === "filled" && n > 0 && n < coords.length - 1);
          }
        }
        return { track: t2, idx, bare, gaps: plan.parts.filter((p) => p.kind === "unfilled").map((p) => ({ from: p.coords[0], to: p.coords[1] })) };
      };
      if (valhallaBase() !== "" && hasSpread && lanesOf.length > 0) {
        // Each leg is matched on its own, so the way back is never pulled onto the way there.
        const pinned = (l: (typeof lanesOf)[number]): SnapPoint[] => [
          ...(startPt && l.idx[0] === 0 ? [{ ...startPt, t: synthT(firstT, -60), pin: true }] : []),
          ...[...new Set(l.idx)].map((i) => valid[i]),
          ...(endPt && !sameSpot && l.idx[l.idx.length - 1] === valid.length - 1 ? [{ ...endPt, t: synthT(lastT, 60), pin: true }] : []),
        ];
        const inputs = lanesOf.map(pinned);
        Promise.all(inputs.map((p) => snapToRoads(p, ac.signal))).then((plans) => {
          if (ac.signal.aborted || mapRef.current !== map) return;
          let filled = 0, all = 0;
          // A split drive's halves hold the turning point both (the same fix, at the same place): they are joined again after each is matched.
          // Legs that lie apart are never joined: nothing was recorded between them.
          const turned = lanesOf.map((l, n) => {
            if (n === 0) return false;
            const a = valid[lanesOf[n - 1].idx[lanesOf[n - 1].idx.length - 1]], b = valid[l.idx[0]];
            return a.t === b.t && a.lat === b.lat && a.lon === b.lon;
          });
          lanesOf = lanesOf.map((l, n) => {
            const plan = plans[n];
            const road = plan && plan.parts.length > 0 ? matched(plan, [...new Set(l.idx)]) : null;
            const next = road && road.track.length >= 2 ? { ...l, ...road } : l;
            const cum = cumOf(next.track);
            all += cum[cum.length - 1] ?? 0;
            filled += (cum[cum.length - 1] ?? 0) * (plan?.filledShare ?? 0);
            return next;
          });
          lanesOf = fillFromOtherWay(lanesOf, inputs);
          lanesOf.forEach((l, n) => {
            if (!turned[n]) return;
            const end = lanesOf[n - 1].track[lanesOf[n - 1].track.length - 1];
            lanesOf[n] = { ...l, track: [end, ...l.track], idx: [l.idx[0], ...l.idx], bare: [false, ...l.bare] };
          });
          onFilledShareRef.current?.(all > 0 ? filled / all : 0);
          if (styleReady) draw();
          const b = boundsOf(lanesOf.flatMap((l) => l.track));
          if (b) { fitBox = b; fit(); }
        });
      } else if (valhallaBase() !== "" && hasSpread) {
        snapToRoads(tracePoints, ac.signal).then((plan) => {
          if (ac.signal.aborted || mapRef.current !== map || !plan || plan.parts.length === 0) return;
          const road = matched(plan, valid.map((_, i) => i));
          if (road.track.length >= 2) {
            track = road.track;
            trackIdx = road.idx;
            trackBare = road.bare;
            trackCum = cumOf(track);
          }
          gaps = road.gaps;
          onFilledShareRef.current?.(plan.filledShare);
          if (styleReady) draw();
          const b = boundsOf(road.track);
          if (b) { fitBox = b; fit(); }
        });
      }

      // The container may be sized after mount (a freshly revealed card): resize and refit whenever it changes.
      let resizedWhileLost = false;
      const ro = new ResizeObserver(() => {
        if (!alive || mapRef.current !== map) return;
        if (context.lost) { resizedWhileLost = true; return; }
        map.resize();
        fit();
      });
      // followContextLoss listens first, so the context counts as back by now.
      map.on("webglcontextrestored", () => { if (resizedWhileLost) { resizedWhileLost = false; map.resize(); fit(); } });
      ro.observe(el);
      cleanups.push(() => ro.disconnect());
      map.once("load", fit);
      cleanups.push(() => {
        cursorRef.current?.remove();
        cursorRef.current = null;
        readoutMarkerRef.current?.remove();
        readoutMarkerRef.current = null;
        map.remove();
        mapRef.current = null;
      });
    })().catch((err) => console.warn("map failed to start:", err instanceof Error ? err.message : err));

    return () => { for (const c of cleanups.reverse()) c(); };
    // points is an array derived upstream; re-run only when its identity or the endpoints change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supported, points, start?.lat, start?.lon, end?.lat, end?.lon, fixAgeSeconds, packKWh, stops, ways]);

  // The scrub dot and its readout follow cursorTime without rebuilding the map.
  useEffect(() => {
    const map = mapRef.current;
    const timed = timedRef.current;
    if (!map) return;
    if (cursorTime == null || !Number.isFinite(cursorTime) || timed.length === 0) {
      cursorRef.current?.remove();
      cursorRef.current = null;
      readoutMarkerRef.current?.remove();
      readoutMarkerRef.current = null;
      return;
    }
    let best = timed[0];
    let bestD = Math.abs(timed[0].t - cursorTime);
    for (let i = 1; i < timed.length; i++) {
      const d = Math.abs(timed[i].t - cursorTime);
      if (d < bestD) { bestD = d; best = timed[i]; }
    }
    const text = readoutRef.current?.(best.i) ?? "";
    if (cursorRef.current) {
      cursorRef.current.setLngLat([best.lon, best.lat]);
      readoutMarkerRef.current?.setLngLat([best.lon, best.lat]);
      const el = readoutMarkerRef.current?.getElement();
      if (el) el.textContent = text;
    } else {
      void loadMapLibre().then((ml) => {
        if (mapRef.current !== map || cursorRef.current) return;
        cursorRef.current = new ml.Marker({ element: cursorElement() }).setLngLat([best.lon, best.lat]).addTo(map);
        if (text) {
          readoutMarkerRef.current = new ml.Marker({ element: readoutElement(text), anchor: "bottom-left", offset: [10, -12] }).setLngLat([best.lon, best.lat]).addTo(map);
        }
      });
    }
  }, [cursorTime, points]);

  if (!supported) return <MapUnavailable height={height} />;
  return (
    <>
      <div ref={ref} className="rounded-lg overflow-hidden border border-neutral-800" style={{ height }} />
      <div ref={dockRef} data-legend-dock className="rivolt-legend-dock" />
    </>
  );
}

// nearestIndex is the index of the recorded sample nearest a snapped coordinate (flat-earth distance), so the snapped line takes that sample's value.
function nearestIndex(pts: { lat: number; lon: number }[], lat: number, lon: number): number {
  let bestI = 0;
  let bestD = Infinity;
  const cos = Math.cos((lat * Math.PI) / 180);
  for (let i = 0; i < pts.length; i++) {
    const dy = (pts[i].lat - lat) * 111111;
    const dx = (pts[i].lon - lon) * 111111 * cos;
    const d = dx * dx + dy * dy;
    if (d < bestD) { bestD = d; bestI = i; }
  }
  return bestI;
}
