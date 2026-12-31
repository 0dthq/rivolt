import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadMapLibre = vi.fn();
vi.mock("./loader", () => ({ loadMapLibre: () => loadMapLibre() }));
const webgl = vi.fn();
vi.mock("./webgl", () => ({ webglAvailable: () => webgl() }));
// jsdom has no canvas to draw the direction arrows on.
vi.mock("./ways", async (actual) => ({ ...(await actual<typeof import("./ways")>()), addArrow: () => {} }));
vi.mock("../lib/config", () => ({
  ensureConfig: () => Promise.resolve(),
  tilesPMTilesURL: () => "/api/maps/tiles/us.pmtiles",
  tilesGlyphsURL: () => "",
  tilesDEM: () => ({ url: "", minZoom: 3, maxZoom: 10 }),
  tilesRadar: () => radarCfg,
  valhallaBase: () => (globalThis as { __valhalla?: string }).__valhalla ?? "",
  bookingAffiliateID: () => "",
  useDesignPreview: () => designPreview.on,
}));
const designPreview = vi.hoisted(() => ({ on: false }));
const radarCfg = vi.hoisted(() => ({ url: "", frameUrl: "", minZoom: 3, maxZoom: 9 }));
const findLayers = vi.hoisted(() => vi.fn());
const findOfNetworks = vi.hoisted(() => vi.fn());
vi.mock("../lib/poi", () => ({
  findLayersAlongPath: findLayers,
  findChargersOfNetworks: findOfNetworks,
  HOTEL_FACILITY_TYPES: new Set<string>(),
}));
// The Trip planner settings the map starts from; a test sets `plannerPrefs` before it renders.
const plannerState = vi.hoisted(() => ({
  prefs: { drive_mode: "", corridor: "normal", start_exclude_mi: 25, min_fast_kw: 0, layers_on: ["dcfc"], preferred_only: false, weather_on: true, radar_on: false } as Record<string, unknown>,
  settled: true,
  loaded: true,
}));
const savePrefs = vi.hoisted(() => vi.fn());
vi.mock("../lib/plannerPrefs", () => ({
  usePlannerPrefs: () => plannerState,
  useSavePlannerPrefs: () => ({ mutate: savePrefs }),
  layerFiltersOf: (p: { corridor: string; start_exclude_mi: number; min_fast_kw: number }) => ({ preset: p.corridor, start_exclude_mi: p.start_exclude_mi, min_fast_kw: p.min_fast_kw }),
}));

import { TripRouteMap } from "./TripRouteMap";
import { tripCardText } from "./tripPure";
import type { TripRoute } from "../lib/api";

class FakeMap {
  static last: FakeMap | undefined;
  handlers: Record<string, ((e?: unknown) => void)[]> = {};
  layers = new Set<string>();
  sources = new Map<string, { setData: (d: unknown) => void }>();
  removed = false;
  scrollZoom = { enable: vi.fn(), disable: vi.fn() };
  touchZoomRotate = { disableRotation: vi.fn() };
  constructor(public opts: Record<string, unknown>) {
    FakeMap.last = this;
    queueMicrotask(() => this.fire("style.load"));
  }
  on(ev: string, a?: unknown, b?: unknown) { (this.handlers[ev] ??= []).push((typeof a === "function" ? a : b) as () => void); return this; }
  once(ev: string, fn: () => void) { return this.on(ev, fn); }
  off() { return this; }
  fire(ev: string) { for (const h of this.handlers[ev] ?? []) h(); }
  controlsAdded: unknown[] = [];
  addControl(c: unknown) { this.controlsAdded.push(c); return this; }
  removeControl(c: unknown) { this.controlsAdded = this.controlsAdded.filter((x) => x !== c); return this; }
  getStyle() { return { layers: [] }; }
  images = new Set<string>();
  hasImage(id: string) { return this.images.has(id); }
  addImage(id: string) { this.images.add(id); }
  removeImage(id: string) { this.images.delete(id); }
  project() { return { x: 10, y: 10 }; }
  getContainer() { return { clientWidth: 400, clientHeight: 300 }; }
  setPaintProperty() {}
  addSource(id: string, spec?: { data?: unknown }) { this.sources.set(id, { setData: (d: unknown) => { if (id === "rivolt-track") this.lastData = d; } }); if (id === "rivolt-track") this.lastData = spec?.data; }
  get lastData() { return this.trackData.at(-1); }
  set lastData(d: unknown) { this.trackData.push(d); }
  trackData: unknown[] = [];
  getSource(id: string) { return this.sources.get(id); }
  // The set's order is the drawing order, later on top; beforeId puts a layer under that one, as the library does.
  addLayer(l: { id: string }, beforeId?: string) {
    const order = [...this.layers];
    const at = beforeId ? order.indexOf(beforeId) : -1;
    order.splice(at < 0 ? order.length : at, 0, l.id);
    this.layers = new Set(order);
  }
  removeLayer(id: string) { this.layers.delete(id); }
  removeSource(id: string) { this.sources.delete(id); }
  getLayer(id: string) { return this.layers.has(id) ? {} : undefined; }
  // The library's isStyleLoaded() is false while any source is loading a tile; the component must not depend on it.
  isStyleLoaded() { return false; }
  setStyle() { return this; }
  fitBounds = vi.fn();
  easeTo = vi.fn();
  resize = vi.fn();
  triggerRepaint = vi.fn();
  queryRenderedFeatures() { return [{}]; }
  getCanvas() { return document.createElement("canvas"); }
  remove() { this.removed = true; }
}
// As MapLibre 6.22 does with a map that was removed: addSource finds no style, makes an empty one, which fires style.load inside the same call,
// and only then adds the source.
class RemovableMap extends FakeMap {
  private styleless = false;
  drawnAfterRemove: string[] = [];
  addSource(id: string, spec?: { data?: unknown }) {
    if (this.removed) this.drawnAfterRemove.push(id);
    if (this.styleless) { this.styleless = false; this.fire("style.load"); }
    if (this.sources.has(id)) throw new Error(`Source "${id}" already exists.`);
    super.addSource(id, spec);
  }
  remove() { super.remove(); this.styleless = true; this.sources.clear(); this.layers.clear(); }
}
// One screen pixel per 1e-4 degree, for the two lanes, which are laid in screen pixels.
class ProjectedMap extends FakeMap {
  project(...at: unknown[]) { const [lon, lat] = at[0] as [number, number]; return { x: lon * 1e4, y: -lat * 1e4 }; }
  unproject([x, y]: [number, number]) { return { lng: x / 1e4, lat: -y / 1e4 }; }
  moveLayer() {}
}
class FakeMarker {
  static all: { element: HTMLElement }[] = [];
  constructor(public opts: { element: HTMLElement }) { FakeMarker.all.push(opts); }
  get element() { return this.opts.element; }
  setLngLat() { return this; }
  getLngLat() { return { lng: 0, lat: 0 }; }
  getElement() { return this.opts.element; }
  addTo() { return this; }
  remove() {}
}
class FakePopup {
  setLngLat() { return this; }
  setHTML() { return this; }
  addTo() { return this; }
  remove() {}
  getElement() { return null; }
}
class FakeControl {}
class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

const wp = (lat: number, lon: number, name: string) => ({ WaypointType: name === "Stop" ? "charger" : "other", Latitude: lat, Longitude: lon, Name: name, MaxPowerKW: 0, ChargeDurationSec: 0, ArrivalSoC: 80, DepartureSoC: 80, AdapterRequired: false });
// A made-up straight trip near (10, 10).
const encodeLine = (pts: [number, number][]) => {
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let out = "";
    while (n >= 0x20) { out += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
    return out + String.fromCharCode(n + 63);
  };
  let pl = 0, po = 0, out = "";
  for (const [la, lo] of pts) {
    const a = Math.round(la * 1e6), b = Math.round(lo * 1e6);
    out += enc(a - pl) + enc(b - po);
    pl = a; po = b;
  }
  return out;
};
// Every line the map was ever given, as [lat, lon] points: what a person could have seen, not only what is left at the end.
const everDrawn = (m = FakeMap.last) =>
  (m?.trackData ?? []).flatMap((d) => (d as { features: { geometry: { coordinates: [number, number][] } }[] }).features.map((f) => f.geometry.coordinates.map(([lon, lat]) => [Number(lat.toFixed(6)), Number(lon.toFixed(6))])));
const route = { Waypoints: [wp(10, 10, "A"), wp(10.5, 10.5, "Stop"), wp(11, 11, "B")] } as unknown as TripRoute;

describe("TripRouteMap", () => {
  beforeEach(() => {
    FakeMarker.all = [];
    findLayers.mockResolvedValue({ pois: [], total: 0 });
    findOfNetworks.mockResolvedValue([]);
    plannerState.settled = true;
    plannerState.loaded = true;
    plannerState.prefs = { drive_mode: "", corridor: "normal", start_exclude_mi: 25, min_fast_kw: 0, layers_on: ["dcfc"], preferred_only: false, weather_on: true, radar_on: false };
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    webgl.mockReturnValue(true);
    loadMapLibre.mockResolvedValue({ Map: FakeMap, Marker: FakeMarker, Popup: FakePopup, NavigationControl: FakeControl, AttributionControl: FakeControl });
  });
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("draws a round trip that comes back on its own road as two lanes with arrows, again after a zoom", async () => {
    cleanup();
    loadMapLibre.mockResolvedValue({ Map: ProjectedMap, Marker: FakeMarker, Popup: FakePopup, NavigationControl: FakeControl, AttributionControl: FakeControl });
    const north: [number, number][] = Array.from({ length: 21 }, (_, i) => [10 + i * 0.001, 10]);
    const round = { Waypoints: [wp(10, 10, "A"), wp(10.02, 10, "Stop"), wp(10, 10, "A")], route_polyline: encodeLine([...north, ...[...north].reverse().slice(1)]) } as unknown as TripRoute;
    render(<TripRouteMap route={round} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-way-line-1")).toBe(true));
    expect(FakeMap.last!.layers.has("rivolt-way-arrows")).toBe(true);
    const lane = vi.fn();
    FakeMap.last!.sources.get("rivolt-way-1")!.setData = lane;
    FakeMap.last!.fire("zoomend");
    expect(lane).toHaveBeenCalled();
    cleanup(); // its map would go on asking for chargers through the next test
  });

  it("asks for the layers and filters the Trip planner settings chose, and not before they are in", async () => {
    plannerState.settled = false;
    plannerState.prefs = { ...plannerState.prefs, corridor: "wide", start_exclude_mi: 50, min_fast_kw: 150, layers_on: ["dcfc", "hotels"] };
    const { rerender } = render(<TripRouteMap route={route} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
    expect(findLayers).not.toHaveBeenCalled(); // the settings are not in yet: no request with the defaults
    plannerState.settled = true;
    rerender(<TripRouteMap route={route} />);
    await waitFor(() => expect(findLayers.mock.calls.some((c) => c[1].includes("dcfc"))).toBe(true));
    const last = findLayers.mock.calls.find((c) => c[1].includes("dcfc"))!;
    expect(last[1]).toEqual(["dcfc", "hotels"]);
    expect(last[3]).toEqual({ preset: "wide", start_exclude_mi: 50, min_fast_kw: 150 });
  });

  it("saves a chip tap as the account's layers, and not while the saved settings are not in", async () => {
    cleanup(); // the test before leaves its map up
    render(<TripRouteMap route={route} />);
    const hotel = await screen.findByRole("button", { name: "Hotel" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Fast" }).getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(hotel);
    expect(savePrefs).toHaveBeenLastCalledWith({ layers_on: ["dcfc", "hotels"] });
    fireEvent.click(screen.getByRole("button", { name: "Fast" }));
    expect(savePrefs).toHaveBeenLastCalledWith({ layers_on: ["hotels"] });
    cleanup();
    savePrefs.mockClear();
    plannerState.loaded = false; // the read failed: the map runs on the defaults and a save would write them over the rest
    render(<TripRouteMap route={route} />);
    fireEvent.click(await screen.findByRole("button", { name: "Hotel" }));
    expect(screen.getByRole("button", { name: "Hotel" }).getAttribute("aria-pressed")).toBe("true");
    expect(savePrefs).not.toHaveBeenCalled();
    cleanup();
  });

  it("asks to hide nothing near the start for a line that does not start at the trip origin", async () => {
    plannerState.prefs = { ...plannerState.prefs, start_exclude_mi: 50 };
    render(<TripRouteMap route={route} startsAtOrigin={false} dayLabel="Day 2" />);
    await waitFor(() => expect(findLayers).toHaveBeenCalled());
    expect(findLayers.mock.calls.find((c) => c[1].includes("dcfc"))?.[3]).toMatchObject({ start_exclude_mi: 0 });
    findLayers.mockClear();
    cleanup();
    render(<TripRouteMap route={route} />);
    await waitFor(() => expect(findLayers).toHaveBeenCalled());
    expect(findLayers.mock.calls.find((c) => c[1].includes("dcfc"))?.[3]).toMatchObject({ start_exclude_mi: 50 });
  });

  it("offers Try again when the charger request fails, and asking again re-runs the same request", async () => {
    findLayers.mockRejectedValueOnce(new Error("boom"));
    render(<TripRouteMap route={route} />);
    const retry = await screen.findByText("Try again");
    const before = findLayers.mock.calls.filter((c) => c[1].includes("dcfc")).length;
    findLayers.mockResolvedValue({ pois: [], total: 0 });
    fireEvent.click(retry);
    await waitFor(() => expect(findLayers.mock.calls.filter((c) => c[1].includes("dcfc")).length).toBe(before + 1));
    await waitFor(() => expect(screen.queryByText("Try again")).toBeNull());
  });

  it("starts the radar as the Trip planner settings say, and only where the server has radar", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ frame_unix: 1_700_000_000 }) }) as unknown as Response));
    try {
      radarCfg.url = "/api/maps/radar/{z}/{x}/{y}.png";
      radarCfg.frameUrl = "/api/maps/radar/frame";
      plannerState.prefs = { ...plannerState.prefs, radar_on: true };
      render(<TripRouteMap route={route} />);
      const btn = await screen.findByRole("button", { name: "Radar" });
      await waitFor(() => expect(btn.getAttribute("aria-pressed")).toBe("true"));
      expect(await screen.findByText(/^NOAA\/NWS · \d/)).toBeInTheDocument();
      expect(screen.getByRole("status", { name: /^light, moderate, heavy, NOAA\/NWS radar, \d/ })).toBeInTheDocument();
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      cleanup();
      // Settings say off: the button is there and not lit.
      plannerState.prefs = { ...plannerState.prefs, radar_on: false };
      render(<TripRouteMap route={route} />);
      const off = await screen.findByRole("button", { name: "Radar" });
      expect(off.getAttribute("aria-pressed")).toBe("false");
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      cleanup();
      // No radar on the server: no button, whatever the setting.
      radarCfg.url = "";
      plannerState.prefs = { ...plannerState.prefs, radar_on: true };
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      expect(screen.queryByRole("button", { name: "Radar" })).toBeNull();
    } finally {
      cleanup();
      radarCfg.url = "";
      radarCfg.frameUrl = "";
      vi.unstubAllGlobals();
    }
  });

  it("shows the radar in the signed-out demo from the demo routes, and nothing when a limit is hit (429); nothing is said when the server refuses the frame (401/403)", async () => {
    radarCfg.url = "/api/maps/radar/{z}/{x}/{y}.png";
    radarCfg.frameUrl = "/api/maps/radar/frame";
    plannerState.prefs = { ...plannerState.prefs, radar_on: true };
    try {
      // The demo: the server advertises the demo's own routes (the mocked config stands for them), so the radar draws like any other.
      const demoFetch = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ frame_unix: 1_700_000_000 }) }) as unknown as Response);
      vi.stubGlobal("fetch", demoFetch);
      window.history.pushState({}, "", "/demo/trips/plan");
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-radar-layer")).toBe(true));
      expect(screen.getByRole("button", { name: "Radar" })).toBeInTheDocument();
      expect(screen.queryByText(/Radar unavailable/)).toBeNull();
      cleanup();
      // Past a limit (429) in the demo: no button, no text, no layer.
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 429, json: async () => ({}) }) as unknown as Response));
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Radar" })).toBeNull());
      expect(screen.queryByText(/Radar unavailable/)).toBeNull();
      expect(FakeMap.last?.layers.has("rivolt-radar-layer")).toBe(false);
      cleanup();
      window.history.pushState({}, "", "/");
      // Signed in but refused: the button goes and nothing says "unavailable".
      for (const status of [401, 403]) {
        vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status, json: async () => ({}) }) as unknown as Response));
        render(<TripRouteMap route={route} />);
        await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
        await waitFor(() => expect(screen.queryByRole("button", { name: "Radar" })).toBeNull());
        expect(screen.queryByText(/Radar unavailable/)).toBeNull();
        expect(FakeMap.last?.layers.has("rivolt-radar-layer")).toBe(false);
        cleanup();
      }
      // NOAA down (503) for a signed-in user still says so.
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response));
      render(<TripRouteMap route={route} />);
      expect(await screen.findByText("Radar unavailable")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Radar" })).toBeInTheDocument();
    } finally {
      cleanup();
      window.history.pushState({}, "", "/");
      radarCfg.url = "";
      radarCfg.frameUrl = "";
      vi.unstubAllGlobals();
    }
  });

  it("stops reserving the radar row's room once the frame is refused, and reframes the route", async () => {
    radarCfg.url = "/api/maps/radar/{z}/{x}/{y}.png";
    radarCfg.frameUrl = "/api/maps/radar/frame";
    plannerState.prefs = { ...plannerState.prefs, radar_on: true };
    // A sized map under a phone sheet, so the fit runs and the strip on the sheet's edge counts.
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const sheet = document.createElement("div");
    sheet.setAttribute("data-plan-sheet", "");
    document.body.appendChild(sheet);
    const lastBottom = () => (FakeMap.last?.fitBounds.mock.calls.at(-1)?.[1] as { padding: { bottom: number } }).padding.bottom;
    try {
      vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ frame_unix: 1_700_000_000 }) }) as unknown as Response));
      render(<TripRouteMap route={route} fill />);
      await screen.findByText(/^NOAA\/NWS · \d/);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      FakeMap.last?.fire("load");
      await waitFor(() => expect(FakeMap.last?.fitBounds).toHaveBeenCalled());
      const withRadar = lastBottom();
      cleanup();
      // The refusal lands after the route was framed: the map reframes without the strip's room.
      let refuse = () => {};
      vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((res) => { refuse = () => res({ ok: false, status: 401, json: async () => ({}) } as unknown as Response); })));
      render(<TripRouteMap route={route} fill />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      FakeMap.last?.fire("load");
      await waitFor(() => expect(FakeMap.last?.fitBounds).toHaveBeenCalled());
      expect(lastBottom()).toBe(withRadar);
      refuse();
      await waitFor(() => expect(screen.queryByRole("button", { name: "Radar" })).toBeNull());
      await waitFor(() => expect(lastBottom()).toBeLessThan(withRadar));
    } finally {
      cleanup();
      sheet.remove();
      w.mockRestore();
      h.mockRestore();
      radarCfg.url = "";
      radarCfg.frameUrl = "";
      vi.unstubAllGlobals();
    }
  });

  it("frames for the height the phone's sheet is going to, not for where its slide has got to", async () => {
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    // A sheet going to 100 px; its top edge is where the slide has got to.
    const sheet = document.createElement("div");
    sheet.setAttribute("data-plan-sheet", "");
    sheet.style.height = "100px";
    document.body.appendChild(sheet);
    let sheetTop = 0;
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return { top: this === sheet ? sheetTop : 0, bottom: this.hasAttribute("data-map-chips") ? 0 : 800 } as DOMRect;
    });
    const bottomAt = async (top: number) => {
      sheetTop = top;
      FakeMap.last = undefined; // the map before this one is gone but still answers
      render(<TripRouteMap route={route} fill />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      FakeMap.last?.fire("load");
      await waitFor(() => expect(FakeMap.last?.fitBounds).toHaveBeenCalled());
      const b = (FakeMap.last?.fitBounds.mock.calls.at(-1)?.[1] as { padding: { bottom: number } }).padding.bottom;
      cleanup();
      return b;
    };
    try {
      const rested = await bottomAt(700);
      expect(rested).toBe(112);
      expect(await bottomAt(632)).toBe(112); // still 68 px above where it will rest
    } finally {
      cleanup();
      sheet.remove();
      rect.mockRestore();
      w.mockRestore();
      h.mockRestore();
    }
  });

  // Under 200 px (Safari's aA 300 %) the trip card is display: none: its margin and the room above it are not reserved, so the strip of map keeps them.
  it("reserves room under the route for the trip card only while it is drawn", async () => {
    const w = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const bottomWith = async (drawn: boolean) => {
      render(<TripRouteMap route={route} fill />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      const card = document.createElement("div");
      card.className = "rivolt-trip-card";
      card.style.marginBottom = "22px";
      // jsdom draws nothing: getClientRects is empty, as for display: none. A drawn card has a box.
      if (drawn) card.getClientRects = () => [{}] as unknown as DOMRectList;
      (FakeMap.last!.opts.container as HTMLElement).appendChild(card);
      FakeMap.last?.fire("load");
      await waitFor(() => expect(FakeMap.last?.fitBounds).toHaveBeenCalled());
      const b = (FakeMap.last?.fitBounds.mock.calls.at(-1)?.[1] as { padding: { bottom: number } }).padding.bottom;
      cleanup();
      return b;
    };
    try {
      expect(await bottomWith(true)).toBe(22 + 28);
      expect(await bottomWith(false)).toBe(24);
    } finally {
      cleanup();
      w.mockRestore();
      h.mockRestore();
    }
  });

  it("draws the radar layer on the first plan with radar on, with no toggle (tiles still loading)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ frame_unix: 1_700_000_000 }) }) as unknown as Response));
    try {
      radarCfg.url = "/api/maps/radar/{z}/{x}/{y}.png";
      radarCfg.frameUrl = "/api/maps/radar/frame";
      plannerState.prefs = { ...plannerState.prefs, radar_on: true };
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-radar-layer")).toBe(true));
    } finally {
      cleanup();
      radarCfg.url = "";
      radarCfg.frameUrl = "";
      vi.unstubAllGlobals();
    }
  });

  it("says the map is unavailable without WebGL and never loads MapLibre", () => {
    webgl.mockReturnValue(false);
    render(<TripRouteMap route={route} />);
    expect(screen.getByRole("status").textContent).toMatch(/can't be drawn/);
    expect(loadMapLibre).not.toHaveBeenCalled();
  });

  it("keeps the stops' labels over the charger dots", async () => {
    // jsdom has no 2D canvas, so no label pictures: a stand-in that draws nothing.
    const ctx = { measureText: () => ({ width: 40 }), getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(4) }) };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(new Proxy(ctx, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => {}), set: () => true }) as never);
    render(<TripRouteMap route={route} />);
    await waitFor(() => expect([...(FakeMap.last?.layers ?? [])]).toEqual(expect.arrayContaining(["rivolt-pills", "rivolt-chargers-dots"])));
    const order = [...FakeMap.last!.layers];
    expect(order.indexOf("rivolt-chargers-dots")).toBeLessThan(order.indexOf("rivolt-pin-reserve"));
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockRestore();
  });

  it("draws a marker per waypoint and reports a click as the waypoint's index", async () => {
    const onSelect = vi.fn();
    render(<TripRouteMap route={route} onSelectStop={onSelect} />);
    await waitFor(() => expect(FakeMarker.all).toHaveLength(3));
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
    fireEvent.click(FakeMarker.all[1].element);
    expect(onSelect).toHaveBeenCalledWith(1);
  });

  it("draws a route that arrives after the style loaded, even while tiles are still loading (isStyleLoaded false)", async () => {
    // Valhalla answers after the map and its style exist: four points against the three waypoints, so the snapped path is told from the straight legs.
    const snapped: [number, number][] = [[10, 10], [10.2, 10.3], [10.7, 10.6], [11, 11]];
    const enc = (v: number) => {
      let n = v < 0 ? ~(v << 1) : v << 1;
      let out = "";
      while (n >= 0x20) { out += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; }
      return out + String.fromCharCode(n + 63);
    };
    let pl = 0, po = 0, shape = "";
    for (const [la, lo] of snapped) {
      const a = Math.round(la * 1e6), b = Math.round(lo * 1e6);
      shape += enc(a - pl) + enc(b - po);
      pl = a; po = b;
    }
    (globalThis as { __valhalla?: string }).__valhalla = "/valhalla";
    vi.stubGlobal("fetch", () => new Promise((res) => setTimeout(() => res({ ok: true, json: async () => ({ trip: { legs: [{ shape }] } }) }), 30)));
    try {
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
      await waitFor(() => {
        const d = FakeMap.last?.lastData as { features: { geometry: { coordinates: number[][] } }[] } | undefined;
        expect(d?.features[0].geometry.coordinates).toHaveLength(4);
      });
    } finally {
      delete (globalThis as { __valhalla?: string }).__valhalla;
    }
  });

  describe("the road line", () => {
    const ROAD: [number, number][] = [[10, 10], [10.2, 10.3], [10.5, 10.5], [10.7, 10.6], [11, 11]];
    const withLine = { ...route, Geometry: encodeLine(ROAD), GeometryPrecision: 6 } as unknown as TripRoute;
    const styled = () => waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
    const valhalla = (answer: () => Promise<unknown>) => {
      (globalThis as { __valhalla?: string }).__valhalla = "/valhalla";
      const f = vi.fn((_init: RequestInit) => answer());
      // Only the route requests count; the page's other reads get nothing.
      vi.stubGlobal("fetch", (url: string, init: RequestInit) => (String(url).startsWith("/valhalla") ? f(init) : new Promise(() => {})));
      return f;
    };
    const ok = (pts: [number, number][]) => Promise.resolve({ ok: true, json: async () => ({ trip: { legs: [{ shape: encodeLine(pts) }] } }) });
    beforeEach(() => { cleanup(); FakeMap.last = undefined; });
    afterEach(() => { delete (globalThis as { __valhalla?: string }).__valhalla; });

    it("is the one the plan came with, drawn at once and without asking for another", async () => {
      const f = valhalla(() => ok([[1, 1], [2, 2]]));
      render(<TripRouteMap route={withLine} />);
      await styled();
      for (const l of everDrawn()) expect(l).toEqual(ROAD);
      expect(everDrawn().length).toBeGreaterThan(0);
      expect(f).not.toHaveBeenCalled();
      expect(document.querySelector("[data-route-line]")).toBeNull();
    });

    it("is never straight legs: a plan without one shows its stops and says it is being drawn", async () => {
      let answer: (v: unknown) => void = () => {};
      valhalla(() => new Promise((res) => { answer = res; }));
      render(<TripRouteMap route={route} />);
      expect((await screen.findByText("Drawing the route")).getAttribute("role")).toBe("status");
      await styled();
      expect(FakeMarker.all).toHaveLength(3);
      expect(everDrawn()).toEqual([]);
      answer(await ok(ROAD));
      await waitFor(() => expect(everDrawn()).toEqual([ROAD]));
      expect(screen.queryByText("Drawing the route")).toBeNull();
    });

    it("says so when the route service fails, draws nothing, and asks again on a tap", async () => {
      let fail = true;
      const f = valhalla(() => (fail ? Promise.resolve({ ok: false }) : ok(ROAD)));
      render(<TripRouteMap route={route} />);
      await screen.findByText(/The route line couldn't be loaded/);
      await styled();
      expect(everDrawn()).toEqual([]);
      // Chargers are still looked for, from stop to stop.
      await waitFor(() => expect(findLayers).toHaveBeenCalled());
      fail = false;
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(everDrawn()).toEqual([ROAD]));
      expect(f).toHaveBeenCalledTimes(2);
    });

    it("says there is none on a server without a route service", async () => {
      render(<TripRouteMap route={route} />);
      await screen.findByText("The route line isn't available for this plan. The map shows its stops.");
      await styled();
      expect(everDrawn()).toEqual([]);
    });

    it("of the plan before is gone when a changed plan comes without one", async () => {
      const { rerender } = render(<TripRouteMap route={withLine} />);
      await styled();
      valhalla(() => new Promise(() => {}));
      const first = FakeMap.last;
      rerender(<TripRouteMap route={{ ...route, Waypoints: [wp(10, 10, "A"), wp(10.2, 10.9, "Stop"), wp(11, 11, "B")] } as unknown as TripRoute} />);
      await screen.findByText("Drawing the route");
      expect(first?.removed).toBe(true);
      expect(FakeMap.last).not.toBe(first);
      expect(everDrawn()).toEqual([]);
    });

    it("asked for avoids what the plan avoids and makes every stop a stop, as the server does", async () => {
      const f = valhalla(() => ok(ROAD));
      render(<TripRouteMap route={route} avoid={{ avoid_tolls: true, avoid_ferries: true, avoid_highways: true }} />);
      await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
      const body = JSON.parse(f.mock.calls[0][0].body as string);
      expect(body.costing_options).toEqual({ auto: { use_tolls: 0, use_ferry: 0, use_highways: 0 } });
      // "through" would forbid turning round at a charger and add a loop past it.
      expect(body.locations.map((l: { type: string }) => l.type)).toEqual(["break", "break", "break"]);
      cleanup();
      render(<TripRouteMap route={route} />);
      await waitFor(() => expect(f).toHaveBeenCalledTimes(2));
      expect(JSON.parse(f.mock.calls[1][0].body as string)).not.toHaveProperty("costing_options");
    });
  });

  it("draws the route in one colour with a one-line card: day, distance, stops, time", async () => {
    const r = { ...route, TotalDriveDistanceMeters: 367_000, TotalTripDurationSec: 14_700 } as unknown as TripRoute;
    render(<TripRouteMap route={r} dayLabel="Day 2" />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-track-main")).toBe(true));
    await waitFor(() => expect(FakeMap.last!.controlsAdded.some((c) => typeof (c as { update?: unknown }).update === "function")).toBe(true));
    // The card's DOM is made when it is added to a real map; check its text through the pure builder the component uses.
    expect(tripCardText({ day: "Day 2", meters: 367_000, stops: 1, seconds: 14_700, unit: "mi" })).toBe("Day 2 · 228 mi · 1 charging stop · 4h 5m");
  });

  it("a charging stop is an amber disc with a bolt; the ends are plain dots", async () => {
    render(<TripRouteMap route={route} />);
    await waitFor(() => expect(FakeMarker.all).toHaveLength(3));
    expect(FakeMarker.all[0].element.textContent).toBe("");
    expect(FakeMarker.all[1].element.querySelector("[data-bolt]") ?? FakeMarker.all[1].element.closest("[data-bolt]")).not.toBeNull();
    expect(FakeMarker.all[2].element.textContent).toBe("");
  });

  it("removes the map when it unmounts", async () => {
    const { unmount } = render(<TripRouteMap route={route} />);
    await waitFor(() => expect(FakeMarker.all).toHaveLength(3));
    unmount();
    expect(FakeMap.last?.removed).toBe(true);
  });

  // The preview's crash, 'Source "rivolt-forecast-radar" already exists': a new plan whose first hour differs, on the same mounted map.
  it("draws nothing on the map that is gone when a new plan leaves at another hour", async () => {
    radarCfg.url = "/r";
    radarCfg.frameUrl = "/f";
    designPreview.on = true;
    plannerState.prefs = { ...plannerState.prefs, radar_on: true };
    loadMapLibre.mockResolvedValue({ Map: RemovableMap, Marker: FakeMarker, Popup: FakePopup, NavigationControl: FakeControl, AttributionControl: FakeControl });
    const hours = [16, 17, 18, 19, 20].map((h, fh) => ({ fh, valid_unix: Date.UTC(2026, 11, 1, h) / 1000 }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ cycle: "2026120112", credit: "x", bounds: [-125, 21, -66, 53], hours, horizon_unix: 0 }), { status: 200 })));
    const at = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
    const leaving = (h: number) => ({ Waypoints: [{ ...wp(40, -100, "A"), DepartureTimeUTC: at(h) }, { ...wp(41, -101, "B"), ArrivalTimeUTC: at(h + 3) }] }) as unknown as TripRoute;
    const { rerender } = render(<TripRouteMap route={leaving(16)} />);
    await waitFor(() => expect(FakeMap.last?.sources.has("rivolt-forecast-radar")).toBe(true));
    const old = FakeMap.last as RemovableMap;
    rerender(<TripRouteMap route={leaving(17)} />);
    expect(old.removed).toBe(true);
    expect(old.drawnAfterRemove).toEqual([]);
    cleanup();
    radarCfg.url = radarCfg.frameUrl = "";
    designPreview.on = false;
  });
});
