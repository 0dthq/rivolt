import type { Map as MLMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { inLanes, layWayRoute, setTurnRoute, type WayLeg } from "./wayRoute";
import { distTo, type Px } from "./ways";

vi.mock("./ways", async (actual) => ({ ...(await actual<typeof import("./ways")>()), addArrow: () => {} }));

// One screen pixel per 1e-5 degree, latitude down the screen as on a map.
function fakeMap() {
  const sources = new Map<string, { data: unknown }>();
  // In drawing order, later on top, as the library keeps them.
  const order: string[] = [];
  const layers = { has: (id: string) => order.includes(id), [Symbol.iterator]: () => order[Symbol.iterator]() };
  // As the library does: a layer put before one that is not there is refused.
  const put = (id: string, before?: string) => {
    if (before && !order.includes(before)) return;
    order.splice(before ? order.indexOf(before) : order.length, 0, id);
  };
  const drop = (id: string) => order.splice(order.indexOf(id), 1);
  const map = {
    project: ([lon, lat]: [number, number]) => ({ x: lon * 1e5, y: -lat * 1e5 }),
    unproject: ([x, y]: [number, number]) => ({ lng: x / 1e5, lat: -y / 1e5 }),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, s: { data: unknown }) => sources.set(id, { data: s.data, setData(d: unknown) { this.data = d; } }),
    getLayer: (id: string) => (layers.has(id) ? {} : undefined),
    addLayer: (l: { id: string }, before?: string) => put(l.id, before),
    getStyle: () => ({ layers: order.map((id) => ({ id, type: id === "label" || id === "rivolt-pills" ? "symbol" : "line" })) }),
    setPaintProperty: () => {},
    removeLayer: (id: string) => drop(id),
  };
  return { map: map as unknown as MLMap, sources, layers, put };
}

const stops = [0, "#111111", 1, "#222222"];
// One straight road, 600 px east and back again.
const road: [number, number][] = Array.from({ length: 21 }, (_, i) => [0, i * 0.0003]);
const there: WayLeg = { way: "out", track: road, stops, gaps: [] };
const back: WayLeg = { way: "back", track: [...road].reverse(), stops, gaps: [] };

describe("layWayRoute", () => {
  it("draws one road driven both ways as two lanes, with arrows on both", () => {
    const { map, sources, layers } = fakeMap();
    const [out, home] = layWayRoute(map, [there, back], [], "dark");
    const mid = (p: [number, number][]) => p.reduce((best, q) => (Math.abs(q[0] - 300) < Math.abs(best[0] - 300) ? q : best));
    // Each to the right of its own travel: eastbound below the road, westbound above it.
    expect(mid(out)[1]).toBeCloseTo(3.25, 1);
    expect(mid(home)[1]).toBeCloseTo(-3.25, 1);
    const turns = (sources.get("rivolt-way-arrows")!.data as { features: { properties: { rotate: number } }[] }).features.map((f) => Math.round(Math.abs(f.properties.rotate)));
    expect(turns.filter((t: number) => t === 0).length).toBeGreaterThan(1);
    expect(turns.filter((t: number) => t === 180).length).toBeGreaterThan(1);
    expect(layers).toContain("rivolt-track-main");
    expect(layers).toContain("rivolt-way-line-1");
  });

  it("lays every casing under every line, so no lane's casing cuts across a turn", () => {
    const { map, layers } = fakeMap();
    layWayRoute(map, [there, back, there, back], [], "light");
    const order = [...layers];
    const casings = order.map((id, i) => (id.startsWith("rivolt-way-casing-") ? i : -1)).filter((i) => i >= 0);
    const lines = order.map((id, i) => (id === "rivolt-track-main" || id.startsWith("rivolt-way-line-") ? i : -1)).filter((i) => i >= 0);
    expect([casings.length, lines.length]).toEqual([4, 4]);
    expect(Math.max(...casings)).toBeLessThan(Math.min(...lines));
  });

  it("keeps a dropout's stretch out of the solid line and draws it faded", () => {
    const { map, sources } = fakeMap();
    layWayRoute(map, [{ ...there, gaps: [{ from: road[8], to: road[12] }] }, back], [], "dark");
    const fills = (sources.get("rivolt-way-fills")!.data as { features: { geometry: { coordinates: unknown[] } }[] }).features;
    expect(fills).toHaveLength(1);
    expect(fills[0].geometry.coordinates.length).toBeGreaterThan(1);
  });

  // Neither way's arrows: a faded stretch lies over the other lane too.
  it("puts no arrow on a faded stretch", () => {
    const { map, sources } = fakeMap();
    layWayRoute(map, [there, { ...back, gaps: [{ from: road[15], to: road[5] }] }], [], "dark");
    type F = { features: { geometry: { coordinates: never } }[] };
    const px = ([lon, lat]: [number, number]): Px => [lon * 1e5, -lat * 1e5];
    const faded = ((sources.get("rivolt-way-fills")!.data as F).features[0].geometry.coordinates as [number, number][]).map(px);
    const arrows = (sources.get("rivolt-way-arrows")!.data as F).features.map((f) => px(f.geometry.coordinates));
    expect(arrows.length).toBeGreaterThan(1);
    expect(arrows.filter((a) => distTo(a, faded) < 8)).toEqual([]);
  });
});

describe("layers of two lanes", () => {
  it("puts a drive's two lanes above the street names and under the place pills, and one line alone under the names", () => {
    for (const legs of [[there, back], [there]]) {
      const { map, layers, put } = fakeMap();
      put("label");
      put("rivolt-pills");
      layWayRoute(map, legs, [], "dark", "label");
      const at = (id: string) => [...layers].indexOf(id);
      for (const id of ["rivolt-way-casing-0", "rivolt-track-main"]) {
        if (legs.length > 1) expect(at(id)).toBeGreaterThan(at("label"));
        else expect(at(id)).toBeLessThan(at("label"));
        expect(at(id)).toBeLessThan(at("rivolt-pills"));
      }
      if (legs.length > 1) expect(at("rivolt-way-arrows")).toBeLessThan(at("rivolt-pills"));
    }
  });
});

describe("setTurnRoute", () => {
  // Made-up road: 2 km north and most of the way back, a point every 100 m or so.
  const north: [number, number][] = Array.from({ length: 21 }, (_, i) => [32 + i * 0.0009, -96]);
  const andBack: [number, number][] = [...north, ...[...north].reverse().slice(1, 15)];
  const draw = (map: MLMap, track: [number, number][]) => setTurnRoute(map, track, "#123456", [], "dark", undefined, true);

  it("lays the lanes above the street names and under the place pills, and the single line under the names", () => {
    const { map, layers, put } = fakeMap();
    put("label");
    put("rivolt-pills");
    setTurnRoute(map, north, "#123456", [], "dark", "label", true);
    const at = (id: string) => [...layers].indexOf(id);
    expect(at("rivolt-track-main")).toBeLessThan(at("label"));

    setTurnRoute(map, andBack, "#123456", [], "dark", "label", true);
    for (const id of ["rivolt-way-casing-0", "rivolt-track-main", "rivolt-way-line-1", "rivolt-way-arrows"]) {
      expect(at(id)).toBeGreaterThan(at("label"));
      expect(at(id)).toBeLessThan(at("rivolt-pills"));
    }
  });

  it("draws one line until the track turns back, then two lanes with arrows, and one line again for a new track", () => {
    const { map, sources, layers } = fakeMap();
    draw(map, north);
    expect(inLanes(map)).toBe(false);
    expect([...layers]).toContain("rivolt-track-glow");

    draw(map, andBack);
    expect(inLanes(map)).toBe(true);
    expect([...layers]).not.toContain("rivolt-track-glow");
    expect([...layers]).toEqual(expect.arrayContaining(["rivolt-track-main", "rivolt-way-line-1", "rivolt-way-arrows"]));
    expect((sources.get("rivolt-way-arrows")!.data as { features: unknown[] }).features.length).toBeGreaterThan(0);

    draw(map, [...north]);
    expect(inLanes(map)).toBe(false);
    expect([...layers].filter((id) => id.startsWith("rivolt-way"))).toEqual([]);
    expect([...layers]).toEqual(expect.arrayContaining(["rivolt-track-glow", "rivolt-track-casing", "rivolt-track-main"]));
  });
});
