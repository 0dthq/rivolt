// A round trip's two lanes: hover picks the leg of the lane under the pointer, wherever the map has been dragged.
import { render, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ ml: undefined as unknown, valhalla: "" }));
// The road match, when it is on, puts each leg a little to one side, as two separate matches may.
let matches = 0;
vi.mock("./snap", async (a) => ({ ...(await a<typeof import("./snap")>()), snapToRoads: async (pts: { lat: number; lon: number }[]) => {
  const off = matches++ % 2 ? -0.0002 : 0.0002;
  return { parts: [{ kind: "matched", coords: pts.map((p) => [p.lat + off, p.lon]) }], filledShare: 0 };
} }));
vi.mock("./loader", () => ({ loadMapLibre: () => Promise.resolve(h.ml) }));
vi.mock("./webgl", () => ({ webglAvailable: () => true }));
vi.mock("./ways", async (a) => ({ ...(await a<typeof import("./ways")>()), addArrow: () => {} }));
vi.mock("../lib/config", () => ({ ensureConfig: () => Promise.resolve(), tilesPMTilesURL: () => "/t.pmtiles", tilesGlyphsURL: () => "/g/{fontstack}/{range}.pbf", tilesDEM: () => ({ url: "/d/{z}/{x}/{y}.png", minZoom: 3, maxZoom: 10 }), valhallaBase: () => h.valhalla, useDesignPreview: () => false }));
import { DriveMap } from "./DriveMap";
class M {
  static last: M; hs: Record<string, ((e?: unknown) => void)[]> = {}; pan = [0, 0]; src = new Map<string, unknown>(); lay = new Set<string>();
  scrollZoom = { enable() {}, disable() {} }; touchZoomRotate = { disableRotation() {} };
  constructor() { M.last = this; queueMicrotask(() => this.fire("style.load")); }
  on(e: string, f: (e?: unknown) => void) { (this.hs[e] ??= []).push(f); return this; } once(e: string, f: () => void) { return this.on(e, f); } off() { return this; }
  fire(e: string, a?: unknown) { for (const f of this.hs[e] ?? []) f(a); }
  addControl(c: { onAdd?: (m: unknown) => HTMLElement }) { if (c.onAdd) document.body.appendChild(c.onAdd(this)); }
  setPaintProperty() {} setLayoutProperty() {} getStyle() { return { layers: [] }; } hasImage() { return true; } addImage() {} removeImage() {}
  addSource(id: string, o: { data?: unknown } = {}) { const s = { data: o.data, setData(d: unknown) { s.data = d; } }; this.src.set(id, s); } getSource(id: string) { return this.src.get(id); }
  addLayer(l: { id: string }) { this.lay.add(l.id); } getLayer(id: string) { return this.lay.has(id) ? {} : undefined; } removeLayer() {}
  setStyle() {} jumpTo() {} fitBounds() {} resize() {} triggerRepaint() {} queryRenderedFeatures() { return []; } getContainer() { return document.body; } remove() {}
  project(p: [number, number] | { lng: number; lat: number }) { const [x, y] = Array.isArray(p) ? p : [p.lng, p.lat]; return { x: x * 1e5 + this.pan[0], y: -y * 1e5 + this.pan[1] }; }
  unproject(p: [number, number]) { return { lng: (p[0] - this.pan[0]) / 1e5, lat: -(p[1] - this.pan[1]) / 1e5 }; }
}
class K { setLngLat() { return this; } addTo() { return this; } remove() {} getElement() { return document.createElement("i"); } }
h.ml = { Map: M, Marker: K, NavigationControl: class {}, AttributionControl: class {} };
vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
// Out 600 px east along y=0, back 600 px west along a parallel road 100 px north.
const out = Array.from({ length: 31 }, (_, i) => ({ lat: 0.00001, lon: 0.0002 * i + 0.00001, t: 1000 + i * 10, s: 30 + i, leg: 0 }));
const back = Array.from({ length: 31 }, (_, i) => ({ lat: 0.001, lon: 0.006 - 0.0002 * i, t: 2000 + i * 10, s: 30 + i, leg: 1 }));
async function hover(pan: [number, number]) {
  const cb = vi.fn();
  const r = render(<DriveMap points={[...out, ...back]} ways={["out", "back"]} onCursorChange={cb} />);
  await waitFor(() => expect(M.last?.lay.has("rivolt-way-line-1")).toBe(true));
  const m = M.last; m.pan = pan; m.fire("movestart"); m.fire("move"); m.fire("moveend");
  const p = m.project([0.003, 0.001]); // on the way back
  m.fire("mousemove", { point: { x: p.x, y: p.y } });
  r.unmount(); M.last = undefined as unknown as M;
  return cb.mock.calls;
}
it("hover on the way back, map not moved", async () => { expect(await hover([0, 0])).toEqual([[2150]]); });
it("hover on the way back after a 100 px drag", async () => { expect(await hover([0, 100])).toEqual([[2150]]); });
it("one way only (a loop that shares no road): one line on the road itself, with arrows", async () => {
  const r = render(<DriveMap points={out} ways={["out"]} />);
  await waitFor(() => expect(M.last?.lay.has("rivolt-way-arrows")).toBe(true));
  expect(M.last.lay.has("rivolt-way-line-1")).toBe(false);
  const drawn = M.last.src.get("rivolt-way-0") as { data: { features: { geometry: { coordinates: [number, number][] } }[] } };
  for (const [, lat] of drawn.data.features[0].geometry.coordinates) expect(lat).toBeCloseTo(0.00001, 6);
  r.unmount();
});
it("a split drive's two halves still meet at the turn once each is matched to the roads", async () => {
  h.valhalla = "/valhalla";
  const turn = out[out.length - 1];
  const r = render(<DriveMap points={[...out, { ...turn, leg: 1 }, ...back.slice(1)]} ways={["out", "back"]} />);
  const line = (i: number) => (M.last?.src.get(`rivolt-way-${i}`) as { data: { features: { geometry: { coordinates: [number, number][] } }[] } }).data.features[0].geometry.coordinates;
  await waitFor(() => expect(line(0)[0][1]).toBeGreaterThan(0.0001)); // the matched lines are on the map
  const [end, start] = [line(0)[line(0).length - 1], line(1)[0]];
  expect(start[0]).toBeCloseTo(end[0], 6);
  expect(start[1]).toBeCloseTo(end[1], 6);
  r.unmount();
  h.valhalla = "";
});
it("two legs with no times that lie apart are not joined after the match: nothing was recorded between them", async () => {
  h.valhalla = "/valhalla";
  const bare = [...out, ...back].map(({ lat, lon, leg }) => ({ lat, lon, leg }));
  const r = render(<DriveMap points={bare} ways={["out", "back"]} />);
  const line = (i: number) => (M.last?.src.get(`rivolt-way-${i}`) as { data: { features: { geometry: { coordinates: [number, number][] } }[] } }).data.features[0].geometry.coordinates;
  await waitFor(() => expect(Math.abs(line(0)[0][1])).toBeGreaterThan(0.0001));
  expect(line(1)[0][1]).toBeGreaterThan(0.0005); // the second leg still starts on its own road, not at the first one's end
  r.unmount();
  h.valhalla = "";
});
