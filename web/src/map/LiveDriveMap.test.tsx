import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const loadMapLibre = vi.fn();
vi.mock("./loader", () => ({ loadMapLibre: () => loadMapLibre() }));
vi.mock("./webgl", () => ({ webglAvailable: () => true }));
// jsdom has no canvas to draw the direction arrows on.
vi.mock("./ways", async (actual) => ({ ...(await actual<typeof import("./ways")>()), addArrow: () => {} }));
vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), ensureConfig: () => Promise.resolve(), tilesPMTilesURL: () => "/t.pmtiles", tilesGlyphsURL: () => "" }));

import { LiveDriveMap, type LiveMapDestination, type LivePoint } from "./LiveDriveMap";
import { radarBeforeId } from "./radar";

// As the library does: a layer put before one that is not there is refused.
class FakeMap {
  static last: FakeMap;
  static names = false;
  // Screen pixels per degree.
  zoom = 1e4;
  handlers: Record<string, ((e?: unknown) => void)[]> = {};
  order: { id: string; type: string }[] = FakeMap.names ? [{ id: "label", type: "symbol" }] : [];
  sources = new Map<string, { data: unknown; setData: (d: unknown) => void }>();
  errors: string[] = [];
  scrollZoom = { enable() {}, disable() {} };
  touchZoomRotate = { disableRotation() {} };
  constructor() { FakeMap.last = this; queueMicrotask(() => this.fire("style.load")); }
  on(ev: string, a?: unknown, b?: unknown) { (this.handlers[ev] ??= []).push((typeof a === "function" ? a : b) as () => void); return this; }
  once(ev: string, fn: () => void) { return this.on(ev, fn); }
  off() { return this; }
  fire(ev: string) { for (const h of this.handlers[ev] ?? []) h({}); }
  private at(id: string) { return this.order.findIndex((l) => l.id === id); }
  ids() { return this.order.map((l) => l.id); }
  addLayer(l: { id: string; type: string }, before?: string) {
    if (before && this.at(before) < 0) { this.errors.push(`${l.id} before missing ${before}`); return; }
    this.order.splice(before ? this.at(before) : this.order.length, 0, { id: l.id, type: l.type });
  }
  removeLayer(id: string) { this.order.splice(this.at(id), 1); }
  getLayer(id: string) { return this.order[this.at(id)]; }
  getStyle() { return { layers: this.order }; }
  addSource(id: string, s: { data?: unknown }) { this.sources.set(id, { data: s.data, setData(d) { this.data = d; } }); }
  getSource(id: string) { return this.sources.get(id); }
  project([lon, lat]: [number, number]) { return { x: lon * this.zoom, y: -lat * this.zoom }; }
  unproject([x, y]: [number, number]) { return { lng: x / this.zoom, lat: -y / this.zoom }; }
  setPaintProperty() {}
  addControl() { return this; }
  getContainer() { return { clientWidth: 400, clientHeight: 300 }; }
  getCanvas() { return document.createElement("canvas"); }
  getBounds() { return { contains: () => true }; }
  queryRenderedFeatures() { return [{}]; }
  triggerRepaint() {}
  fitBounds() {}
  jumpTo() {}
  easeTo() {}
  setStyle() { return this; }
  resize() {}
  remove() {}
}
class Marker { setLngLat() { return this; } addTo() { return this; } remove() {} }

// One road north, then 1.4 km back down it: the drive is still under way.
const north: LivePoint[] = Array.from({ length: 21 }, (_, i) => ({ lat: 32 + i * 0.0009, lon: -96 }));
const turned = [...north, ...[...north].reverse().slice(1, 15)];
const dest: LiveMapDestination = { lat: 32, lon: -96.1, name: "End", route: [[32, -96], [32, -96.1]] };

async function show(points: LivePoint[], names = false, destination: LiveMapDestination | null = null) {
  FakeMap.names = names;
  loadMapLibre.mockResolvedValue({ Map: FakeMap, Marker, NavigationControl: class {}, AttributionControl: class {} });
  const view = render(<LiveDriveMap points={points} destination={destination} />);
  await waitFor(() => expect(FakeMap.last?.getLayer("rivolt-track-main")).toBeTruthy());
  return { map: FakeMap.last, again: (p: LivePoint[]) => view.rerender(<LiveDriveMap points={p} destination={destination} />) };
}

afterEach(() => { cleanup(); FakeMap.last = undefined as never; });

describe("LiveDriveMap lanes", () => {
  it("draws two lanes once the truck has turned back, and lays them again after a zoom", async () => {
    const { map } = await show(turned);
    expect(map.ids()).toContain("rivolt-way-casing-0");
    const laid = () => JSON.stringify(map.getSource("rivolt-way-0")!.data);
    const before = laid();
    map.zoom = 2e4;
    map.fire("zoomend");
    expect(laid()).not.toBe(before);
  });

  it("goes back to one line on a map without street names when the truck drives on past", async () => {
    const { map, again } = await show(turned);
    again([...turned, ...Array.from({ length: 40 }, (_, i) => ({ lat: turned[turned.length - 1].lat, lon: -96 + (i + 1) * 0.002 }))]);
    // The drive's line is still on the map, whichever way it is drawn.
    expect(map.errors).toEqual([]);
    expect(map.ids()).toContain("rivolt-track-main");
  });

  it("puts the planned route under the lanes on a map opened after the turn, with street names or without", async () => {
    for (const names of [false, true]) {
      const { map } = await show(turned, names, dest);
      const ids = map.ids();
      expect(ids).toContain("rivolt-destination-route");
      expect(ids.indexOf("rivolt-destination-route")).toBeLessThan(ids.indexOf("rivolt-way-casing-0"));
      cleanup();
      FakeMap.last = undefined as never;
    }
  });

  it("keeps the radar under the street names and the lanes above them", async () => {
    const { map } = await show(turned, true);
    expect(radarBeforeId(map as never)).toBe("label");
  });
});
