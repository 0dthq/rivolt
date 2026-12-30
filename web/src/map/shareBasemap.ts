// The basemap under a shared picture's route: the area the drive went through, drawn by MapLibre off screen from our own tiles and copied into a
// canvas the card painter uses. The dark share card gets the app's dark basemap with no symbol layer (so no labels at any zoom) and no glyphs; the
// receipts get a map in their paper's colors (light or dark), with the names of states and larger cities only when the picture names places anyway. No sprite, no
// terrain and no radar: the only requests are same-origin tile reads and, for names, our own font files. The route is the server's trimmed
// postcard route (both ends and the saved home already cut off), so the map shows no more than the line did. The map is framed to the segments with at
// least 10% padding and never past zoom 12, carries no marker, pin, scale or compass, and the result is pixels only: no coordinates leave this module
// except as the line's pixel positions in the picture.
import type { GeoJSONSource, LayerSpecification, LngLatBoundsLike, StyleSpecification } from "maplibre-gl";
import { tilesGlyphsURL, tilesPMTilesURL } from "../lib/config";
import { decodePolyline } from "../lib/polyline";
import { RECEIPT_COLORS, type ReceiptTheme } from "../lib/receiptTheme";
import { loadMapLibre } from "./loader";
import { buildStyle } from "./style";
import { webglAvailable } from "./webgl";
import { addArrow, lanes, LOOK, placeArrows, toLngLat, toPx, type Ends, type Way } from "./ways";

export type Basemap = {
  // The map picture, drawn at twice the CSS size so the card (1080 px) stays sharp.
  image: HTMLCanvasElement;
  // The receipt paper this map is drawn for: its route is already in the picture, under the names, and `lines` is empty. False on the share card.
  paper: ReceiptTheme | false;
  // Whether the drawn picture carries a state's or a city's name: open country has neither, whatever was asked for.
  named: boolean;
  // The segments projected into the picture's CSS pixels (w x h), each kept apart so a cut-off stretch is never joined by a line.
  lines: [number, number][][];
  w: number;
  h: number;
};

export const BASEMAP_MAX_ZOOM = 12;
const PAD = 0.1;
const SCALE = 2;
const IDLE_TIMEOUT_MS = 15_000;

// shareBasemapStyle is the card's map style: dark whatever the app's theme (the card is a fixed dark image), labels off.
export function shareBasemapStyle(origin: string, tilesPath: string): StyleSpecification {
  return buildStyle({ flavor: "dark", origin, tilesPath, glyphsPath: "", dem: null });
}

// What a receipt's map changes in the app's basemap. The picture is 1080 px wide and mostly looked at about 360 px wide on a phone, so borders,
// main roads and names are drawn about three times as large as on a map in the app, and in colors that hold up next to the paper.
const fills = (c: (typeof RECEIPT_COLORS)[ReceiptTheme]): Record<string, string> => ({ background: c.mapLand, earth: c.mapLand, water: c.mapWater });
const borders = (c: (typeof RECEIPT_COLORS)[ReceiptTheme]): Record<string, [color: string, width: number]> => ({ water_river: [c.mapWater, 3], boundaries_country: [c.mapCountry, 4], boundaries: [c.mapBorder, 3] });
const nameLooks = (c: (typeof RECEIPT_COLORS)[ReceiptTheme]): Record<string, { size: number; color: string }> => ({ places_region: { size: 24, color: c.mapState }, places_locality: { size: 31, color: c.mapCity } });

// paperBasemapStyle is the map on a receipt: the app's basemap of the paper's theme with the route in it, and names of states and larger cities on top when
// `glyphsPath` is given. Without it there is no symbol layer at all.
export function paperBasemapStyle(origin: string, tilesPath: string, glyphsPath: string, paths: [number, number][][], ways: Way[] = [], theme: ReceiptTheme = "light"): StyleSpecification {
  const style = buildStyle({ flavor: theme, origin, tilesPath, glyphsPath, dem: null });
  const c = RECEIPT_COLORS[theme], PAPER_FILL = fills(c), PAPER_LINE = borders(c), PAPER_NAMES = nameLooks(c);
  const layers = style.layers.flatMap((l): LayerSpecification[] => {
    const with_ = (paint: object, layout: object = {}) => [{ ...l, paint: { ...(l as { paint?: object }).paint, ...paint }, layout: { ...(l as { layout?: object }).layout, ...layout } } as LayerSpecification];
    if (l.type === "symbol") {
      const n = PAPER_NAMES[l.id];
      if (!n) return [];
      const state = l.id === "places_region";
      return with_(
        { "text-color": n.color, "text-halo-color": c.mapHalo, "text-halo-width": 4 },
        { "text-size": n.size, "text-font": ["Noto Sans Medium"], "text-padding": 10, ...(state ? { "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]], "text-letter-spacing": 0.08, "text-variable-anchor": ["center", "top", "bottom", "left", "right"] } : { "text-variable-anchor": ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"], "text-radial-offset": 0.8 }) },
      );
    }
    if (l.type === "background") return with_({ "background-color": PAPER_FILL.background });
    if (PAPER_FILL[l.id]) return with_({ "fill-color": PAPER_FILL[l.id] });
    if (PAPER_LINE[l.id]) return with_({ "line-color": PAPER_LINE[l.id][0], "line-width": PAPER_LINE[l.id][1] });
    if (/^roads_.*casing/.test(l.id)) return []; // the lines below are the whole road at this size
    if (/^roads_(tunnels_|bridges_)?highway$/.test(l.id)) return with_({ "line-color": c.mapHighway, "line-width": 4 });
    if (/^roads_(tunnels_|bridges_)?major$/.test(l.id)) return with_({ "line-color": c.mapMajor, "line-width": 2 });
    return [l];
  });
  const line = (id: string, color: string, width: number) => ({ id, type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": color, "line-width": width } }) as LayerSpecification;
  // The last layer gets its room first: a state's name before a city's.
  layers.sort((a, b) => Number(a.id === "places_region") - Number(b.id === "places_region"));
  const names = layers.findIndex((l) => l.type === "symbol");
  layers.splice(names < 0 ? layers.length : names, 0, line("route-casing", c.mapCasing, 17), line("route", c.wayOut, 10));
  // Unseen letters along the route and around the frame take their room before any name does, so names keep off the line and are never cut
  // by the edge. The frame's line is set once the map knows where its corners are.
  const room = (id: string, source: string) => ({ id, type: "symbol", source, layout: { "symbol-placement": "line", "symbol-spacing": 14, "text-field": "o", "text-font": ["Noto Sans Medium"], "text-size": 10, "text-padding": 0, "text-allow-overlap": true }, paint: { "text-opacity": 0 } }) as LayerSpecification;
  if (names >= 0) {
    layers.push(room("route-room", "route"), room("frame-room", "frame"));
    style.sources = { ...style.sources, frame: { type: "geojson", data: { type: "FeatureCollection", features: [] } } };
  }
  const coordinates = paths.map((p) => p.map(([lat, lon]) => [lon, lat]));
  if (!ways.includes("out") || !ways.includes("back")) return { ...style, layers, sources: { ...style.sources, route: { type: "geojson", data: { type: "Feature", properties: {}, geometry: { type: "MultiLineString", coordinates } } } } };
  for (const l of layers) {
    if (l.id === "route-casing") l.paint = { "line-color": c.mapCasing, "line-width": LOOK.card.casing };
    if (l.id === "route") l.paint = { "line-color": ["match", ["get", "way"], "back", c.wayBack, "out", c.wayOut, c.mapCountry], "line-width": LOOK.card.line };
  }
  const at = layers.findIndex((l) => l.id === "route") + 1;
  layers.splice(at, 0, { id: "route-arrows", type: "symbol", source: "arrows", layout: { "icon-image": ["concat", "arrow-", ["get", "way"]], "icon-rotate": ["get", "rotate"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true } });
  const features = coordinates.map((c, i) => ({ type: "Feature" as const, properties: { way: ways[i] ?? "" }, geometry: { type: "LineString" as const, coordinates: c } }));
  style.sources = { ...style.sources, arrows: { type: "geojson", data: { type: "FeatureCollection", features: [] } } };
  return { ...style, layers, sources: { ...style.sources, route: { type: "geojson", data: { type: "FeatureCollection", features } } } };
}

// renderShareBasemap draws the basemap for the segments into a w x h box, or null when it cannot (no tile archive, no WebGL, a tile read that
// failed, aborted): the card then carries the plain line.
export async function renderShareBasemap(segments: string[], w: number, h: number, look: { paper?: ReceiptTheme; names?: boolean; ways?: Way[] } = {}, signal?: AbortSignal): Promise<Basemap | null> {
  const tiles = tilesPMTilesURL();
  if (!tiles.startsWith("/") || !webglAvailable()) return null;
  // A segment too short to draw is dropped with its way.
  const drawn = segments.map((s, i) => ({ path: decodePolyline(s, 6), way: look.ways?.[i] ?? ("" as Way) })).filter((d) => d.path.length >= 2);
  const paths = drawn.map((d) => d.path), ways = drawn.map((d) => d.way);
  if (paths.length === 0) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const p of paths) for (const [lat, lon] of p) {
    minLat = Math.min(minLat, lat);
    maxLat = Math.max(maxLat, lat);
    minLon = Math.min(minLon, lon);
    maxLon = Math.max(maxLon, lon);
  }
  const ml = await loadMapLibre();
  if (signal?.aborted) return null;
  const el = document.createElement("div");
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = `position:fixed;left:-20000px;top:0;width:${w}px;height:${h}px;pointer-events:none`;
  document.body.appendChild(el);
  const map = new ml.Map({
    container: el,
    style: look.paper ? paperBasemapStyle(location.origin, tiles, look.names ? tilesGlyphsURL() : "", paths, ways, look.paper) : shareBasemapStyle(location.origin, tiles),
    bounds: [[minLon, minLat], [maxLon, maxLat]] as LngLatBoundsLike,
    fitBoundsOptions: { padding: { top: h * PAD, bottom: h * PAD, left: w * PAD, right: w * PAD }, maxZoom: BASEMAP_MAX_ZOOM },
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    pixelRatio: SCALE,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  });
  let failed = false;
  // Before any tile asks for them: an image added on demand reaches only the tile that asked first. The lanes need the map's projection.
  map.once("styledata", () => {
    if (look.paper && look.names) {
      const coordinates = ([[0, 0], [w, 0], [w, h], [0, h], [0, 0]] as [number, number][]).map((p) => { const c = map.unproject(p); return [c.lng, c.lat]; });
      (map.getSource("frame") as GeoJSONSource).setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } });
    }
    if (!look.paper || !ways.includes("out") || !ways.includes("back")) return;
    for (const way of ["out", "back"] as const) addArrow(map, `arrow-${way}`, RECEIPT_COLORS[look.paper][way === "out" ? "wayOut" : "wayBack"], LOOK.card.arrowLong, LOOK.card.arrowWide, LOOK.card.rim);
    const legs = paths.map((p, i) => ({ way: ways[i], pts: toPx(map, p.map(([lat, lon]) => [lon, lat])), ends: [[p[0][1], p[0][0]], [p[p.length - 1][1], p[p.length - 1][0]]] as Ends }));
    const moved = lanes(legs, LOOK.card.offset, 40, LOOK.card.round);
    const laid = legs.map((l, i) => ({ way: l.way, pts: moved[i] }));
    (map.getSource("route") as GeoJSONSource).setData({ type: "FeatureCollection", features: laid.map((l) => ({ type: "Feature", properties: { way: l.way }, geometry: { type: "LineString", coordinates: toLngLat(map, l.pts) } })) });
    (map.getSource("arrows") as GeoJSONSource).setData({ type: "FeatureCollection", features: placeArrows(laid, [], 32, 38).map((r) => ({ type: "Feature", properties: { way: r.way, rotate: r.rotate }, geometry: { type: "Point", coordinates: toLngLat(map, [r.at])[0] } })) });
  });
  map.on("error", (e) => {
    const status = (e as unknown as { error?: { status?: number } }).error?.status;
    // A tile the archive does not hold (404) is empty land or sea; anything else is a read that failed.
    if (status !== 404) failed = true;
    // "idle" is only said while a frame is drawn, and a refused archive draws none: without this the wait below runs to its limit.
    map.triggerRepaint();
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const t = window.setTimeout(() => reject(new Error("timeout")), IDLE_TIMEOUT_MS);
      const onAbort = () => reject(new Error("aborted"));
      signal?.addEventListener("abort", onAbort, { once: true });
      map.once("idle", () => {
        window.clearTimeout(t);
        signal?.removeEventListener("abort", onAbort);
        resolve();
      });
    });
    if (failed) return null;
    const named = !!look.names && map.queryRenderedFeatures().some((f) => f.layer.id === "places_region" || f.layer.id === "places_locality");
    const image = document.createElement("canvas");
    const src = map.getCanvas();
    image.width = src.width;
    image.height = src.height;
    const g = image.getContext("2d");
    if (!g) return null;
    g.drawImage(src, 0, 0);
    const lines = look.paper ? [] : paths.map((p) =>
      p.map(([lat, lon]) => {
        const pt = map.project([lon, lat]);
        return [pt.x, pt.y] as [number, number];
      }),
    );
    return { image, paper: look.paper ?? false, named, lines, w, h };
  } catch {
    return null;
  } finally {
    map.remove();
    el.remove();
  }
}
