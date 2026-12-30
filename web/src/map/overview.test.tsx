import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loadMapLibre = vi.fn();
import { setDistanceUnit } from "../lib/preferences";
vi.mock("./loader", () => ({ loadMapLibre: () => loadMapLibre() }));
const webgl = vi.fn();
vi.mock("./webgl", () => ({ webglAvailable: () => webgl() }));
vi.mock("../lib/config", () => ({
  ensureConfig: () => Promise.resolve(),
  tilesPMTilesURL: () => "/api/maps/tiles/us.pmtiles",
  tilesGlyphsURL: () => "",
  tilesDEM: () => ({ url: "", minZoom: 3, maxZoom: 10 }),
  valhallaBase: () => "",
}));
vi.mock("../lib/poi", () => ({ findNearestCharger: () => Promise.resolve(null) }));

import { ChargeMap } from "./ChargeMap";
import { ChargesOverviewMap } from "./ChargesOverviewMap";
import { DrivesOverviewMap } from "./DrivesOverviewMap";

type Handler = (e: unknown) => void;
class FakeMap {
  static last: FakeMap | undefined;
  handlers: Record<string, Handler[]> = {};
  layerHandlers: Record<string, Handler[]> = {};
  layers = new Set<string>();
  sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>();
  removed = false;
  scrollZoom = { enable: vi.fn(), disable: vi.fn() };
  touchZoomRotate = { disableRotation: vi.fn() };
  fitBounds = vi.fn();
  easeTo = vi.fn();
  resize = vi.fn();
  constructor(public opts: Record<string, unknown>) {
    FakeMap.last = this;
    queueMicrotask(() => this.fire("style.load"));
  }
  // map.on(ev, fn) and map.on(ev, layer, fn)
  on(ev: string, a: unknown, b?: unknown) {
    if (typeof a === "function") (this.handlers[ev] ??= []).push(a as Handler);
    else (this.layerHandlers[`${ev}:${a as string}`] ??= []).push(b as Handler);
    return this;
  }
  fire(ev: string, e?: unknown) { for (const h of this.handlers[ev] ?? []) h(e); }
  fireLayer(ev: string, layer: string, e: unknown) { for (const h of this.layerHandlers[`${ev}:${layer}`] ?? []) h(e); }
  images = new Set<string>();
  hasImage(id: string) { return this.images.has(id); }
  addImage(id: string) { this.images.add(id); }
  off() { return this; }
  triggerRepaint = vi.fn();
  queryRenderedFeatures() { return []; }
  getContainer() { return document.createElement("div"); }
  addControl(c?: { onAdd?: (map: unknown) => void }) { try { c?.onAdd?.(this); } catch { /* a control that needs more of a map than this one has */ } return this; }
  addSource(id: string, spec: { data: unknown }) {
    const src = { data: spec.data, setData: (d: unknown) => { src.data = d; } };
    this.sources.set(id, src);
  }
  getSource(id: string) { return this.sources.get(id); }
  addLayer(l: { id: string }) { this.layers.add(l.id); }
  getLayer(id: string) { return this.layers.has(id) ? {} : undefined; }
  setStyle() { return this; }
  setPaintProperty = vi.fn();
  project = ([lon, lat]: [number, number]) => ({ x: lon * 1000, y: -lat * 1000 });
  unproject = ([x, y]: [number, number]) => ({ lng: x / 1000, lat: -y / 1000 });
  hasImage = () => true;
  removeLayer = vi.fn();
  getCanvas() { return document.createElement("canvas"); }
  getBounds() { return { contains: () => true }; }
  remove() { this.removed = true; }
}
class FakeMarker {
  static all: FakeMarker[] = [];
  removed = false;
  constructor(public opts: { element: HTMLElement }) { FakeMarker.all.push(this); }
  setLngLat() { return this; }
  setPopup() { return this; }
  addTo() { return this; }
  remove() { this.removed = true; }
}
class FakePopup {
  static all: { html: string; removed: boolean }[] = [];
  rec = { html: "", removed: false };
  constructor() { FakePopup.all.push(this.rec); }
  setLngLat() { return this; }
  setHTML(h: string) { this.rec.html = h; return this; }
  setText(t: string) { this.rec.html = t; return this; }
  addTo() { return this; }
  remove() { this.rec.removed = true; }
}
class FakeControl {}
class FakeResizeObserver { observe() {} disconnect() {} }

const charges = [
  { ID: "c1", Lat: 10, Lon: 10, StartedAt: "2026-01-01T00:00:00Z", EnergyAddedKWh: 20, MaxPowerKW: 150 },
  { ID: "c2", Lat: 10.1, Lon: 10.1, StartedAt: "2026-01-02T00:00:00Z", EnergyAddedKWh: 8, MaxPowerKW: 7 },
];
const drives = [
  { ID: "d1", StartLat: 10, StartLon: 10, EndLat: 10.5, EndLon: 10.5, StartedAt: "2026-01-01T00:00:00Z", DistanceMi: 30 },
  { ID: "d2", StartLat: 10.2, StartLon: 10.2, EndLat: 10.6, EndLon: 10.4, StartedAt: "2026-01-02T00:00:00Z", DistanceMi: 12 },
];

beforeEach(() => {
  FakeMarker.all = [];
  FakePopup.all = [];
  FakeMap.last = undefined;
  webgl.mockReturnValue(true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  loadMapLibre.mockResolvedValue({ Map: FakeMap, Marker: FakeMarker, Popup: FakePopup, NavigationControl: FakeControl, AttributionControl: FakeControl });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("overview and charge maps", () => {
  it("each says the map is unavailable without WebGL and never loads MapLibre", () => {
    webgl.mockReturnValue(false);
    render(<><ChargesOverviewMap charges={charges} /><DrivesOverviewMap drives={drives} /><ChargeMap lat={10} lon={10} /></>);
    expect(screen.getAllByRole("status")).toHaveLength(3);
    expect(loadMapLibre).not.toHaveBeenCalled();
  });

  it("charges: one dot per charge, a click on a dot selects that charge", async () => {
    const onSelect = vi.fn();
    render(<ChargesOverviewMap charges={charges} onSelect={onSelect} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-charges-dots")).toBe(true));
    const data = FakeMap.last!.sources.get("rivolt-charges")!.data as { features: { properties: { id: string; color: string } }[] };
    expect(data.features.map((f) => f.properties.id)).toEqual(["c1", "c2"]);
    expect(data.features[0].properties.color).toBe("#f43f5e"); // 150 kW: fast
    expect(data.features[1].properties.color).toBe("#06b6d4"); // 7 kW: level 2
    // A clear symbol at every dot, so the basemap's place labels yield to them; the fit leaves 48 px around (64 below) and stops at zoom 11.
    expect(FakeMap.last!.layers.has("rivolt-charges-room")).toBe(true);
    expect(FakeMap.last!.fitBounds).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maxZoom: 11, padding: expect.objectContaining({ top: 48, left: 48, right: 48 }) }));
    FakeMap.last!.fireLayer("click", "rivolt-charges-dots", { features: [{ properties: { id: "c2" } }] });
    expect(onSelect).toHaveBeenCalledWith("c2");
  });

  it("a trip: the route is fitted above a legend that has wrapped to two lines", async () => {
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(60);
    render(<DrivesOverviewMap drives={drives} legend={[{ color: "#60a5fa", label: "Way back" }]} />);
    await waitFor(() => expect(FakeMap.last?.fitBounds).toHaveBeenCalled());
    const options = FakeMap.last!.fitBounds.mock.calls[0][1] as { padding: { bottom: number } };
    expect(options.padding.bottom).toBeGreaterThanOrEqual(96);
    height.mockRestore();
  });

  it("drives: the tip says the distance in the reader's unit", async () => {
    setDistanceUnit("km");
    render(<DrivesOverviewMap drives={drives} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-drives-hit")).toBe(true));
    FakeMap.last!.fireLayer("mousemove", "rivolt-drives-hit", { features: [{ properties: { id: "d1" } }], lngLat: [10, 10] });
    expect(FakePopup.all.at(-1)!.html).toContain("48.3 km");
    setDistanceUnit("mi");
  });

  it("drives: a line per drive and start and end dots, a click selects the drive", async () => {
    const onSelect = vi.fn();
    render(<DrivesOverviewMap drives={drives} onSelect={onSelect} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-drives-line")).toBe(true));
    const lines = FakeMap.last!.sources.get("rivolt-drives")!.data as { features: { geometry: { coordinates: number[][] } }[] };
    expect(lines.features).toHaveLength(2);
    expect(lines.features[0].geometry.coordinates[0]).toEqual([10, 10]); // [lon, lat]
    const ends = FakeMap.last!.sources.get("rivolt-drive-ends")!.data as { features: unknown[] };
    expect(ends.features).toHaveLength(4);
    expect(FakeMap.last!.layers.has("rivolt-drive-ends-room")).toBe(true);
    expect(FakeMap.last!.fitBounds).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ maxZoom: 11 }));
    FakeMap.last!.fireLayer("click", "rivolt-drives-hit", { features: [{ properties: { id: "d1" } }] });
    expect(onSelect).toHaveBeenCalledWith("d1");
  });

  it("a trip: lines in their own color, stops instead of start and end dots, and a click on a stop is not also one on the drive under it", async () => {
    const onSelect = vi.fn(), onStop = vi.fn();
    render(<DrivesOverviewMap drives={drives.map((d) => ({ ...d, color: "#60a5fa" }))} stops={[{ id: "c1", lat: 10, lon: 10, tip: "Fast <b>charge</b>" }]} legend={[{ color: "#60a5fa", label: "Way back" }]} onSelect={onSelect} onStop={onStop} />);
    await waitFor(() => expect(FakeMap.last?.layers.has("rivolt-drives-ends")).toBe(true));
    const map = FakeMap.last!;
    const ends = map.sources.get("rivolt-drive-ends")!.data as { features: { properties: { id: string } }[] };
    expect(ends.features.map((f) => f.properties.id)).toEqual(["c1"]);
    const lines = map.sources.get("rivolt-drives")!.data as { features: { properties: { color?: string } }[] };
    expect(lines.features.every((f) => f.properties.color === "#60a5fa")).toBe(true);
    expect(map.setPaintProperty).toHaveBeenCalledWith("rivolt-drives-line", "line-color", ["coalesce", ["get", "color"], "#34d399"]);
    map.queryRenderedFeatures = () => [{}] as never;
    map.fireLayer("click", "rivolt-drives-hit", { features: [{ properties: { id: "d1" } }] });
    map.fireLayer("click", "rivolt-drives-ends", { features: [{ properties: { id: "c1", stop: true } }] });
    expect(onSelect).not.toHaveBeenCalled();
    expect(onStop).toHaveBeenCalledWith("c1");
  });

  it("a two-way trip: the lines are solid, so nothing darkens where they meet", async () => {
    render(<DrivesOverviewMap drives={drives.map((d, i) => ({ ...d, way: i ? ("back" as const) : ("out" as const) }))} />);
    await waitFor(() => expect(FakeMap.last!.setPaintProperty).toHaveBeenCalledWith("rivolt-drives-line", "line-opacity", 1));
  });

  it("a two-way trip: a tap picks the lane under it, not the one drawn last", async () => {
    const onSelect = vi.fn();
    // One road both ways; the lanes are drawn a few pixels apart, inside one press area.
    const road = [drives[0], { ...drives[0], ID: "back", StartLat: drives[0].EndLat, StartLon: drives[0].EndLon, EndLat: drives[0].StartLat, EndLon: drives[0].StartLon }];
    render(<DrivesOverviewMap drives={road.map((d, i) => ({ ...d, way: i ? ("back" as const) : ("out" as const) }))} onSelect={onSelect} />);
    await waitFor(() => expect(FakeMap.last!.sources.get("rivolt-drives")).toBeDefined());
    const map = FakeMap.last!;
    const lines = map.sources.get("rivolt-drives")!.data as { features: { properties: { id: string }; geometry: { coordinates: [number, number][] } }[] };
    for (const want of lines.features) {
      const c = want.geometry.coordinates, point = map.project(c[Math.floor(c.length / 2)]);
      // MapLibre lists what is drawn last first.
      map.fireLayer("click", "rivolt-drives-hit", { point, features: [...lines.features].reverse().map((f) => ({ properties: f.properties })) });
      expect(onSelect).toHaveBeenLastCalledWith(want.properties.id);
    }
  });

  it("charge: the recorded pin, labelled with the user's own network, and torn down on unmount", async () => {
    const { unmount } = render(<ChargeMap lat={10} lon={10} ownLabel="Home charger" />);
    await waitFor(() => expect(FakeMarker.all.length).toBe(1));
    await waitFor(() => expect(FakePopup.all.some((p) => p.html.includes("Home charger"))).toBe(true));
    // A clear symbol at the pin so the basemap's place labels yield to it.
    expect(FakeMap.last?.layers.has("rivolt-charge-pins-room")).toBe(true);
    unmount();
    expect(FakeMap.last?.removed).toBe(true);
  });
});
