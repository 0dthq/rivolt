import type { Map as MLMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { layWayRoute, type WayLeg } from "./wayRoute";

vi.mock("./ways", async (actual) => ({ ...(await actual<typeof import("./ways")>()), addArrow: () => {} }));

// One screen pixel per 1e-5 degree, latitude down the screen as on a map.
function fakeMap() {
  const sources = new Map<string, { data: unknown }>();
  const layers = new Set<string>();
  const map = {
    project: ([lon, lat]: [number, number]) => ({ x: lon * 1e5, y: -lat * 1e5 }),
    unproject: ([x, y]: [number, number]) => ({ lng: x / 1e5, lat: -y / 1e5 }),
    getSource: (id: string) => sources.get(id),
    addSource: (id: string, s: { data: unknown }) => sources.set(id, { data: s.data, setData(d: unknown) { this.data = d; } }),
    getLayer: (id: string) => (layers.has(id) ? {} : undefined),
    addLayer: (l: { id: string }) => layers.add(l.id),
    setPaintProperty: () => {},
  };
  return { map: map as unknown as MLMap, sources, layers };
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

  it("keeps a dropout's stretch out of the solid line and draws it faded", () => {
    const { map, sources } = fakeMap();
    layWayRoute(map, [{ ...there, gaps: [{ from: road[8], to: road[12] }] }, back], [], "dark");
    const fills = (sources.get("rivolt-way-fills")!.data as { features: { geometry: { coordinates: unknown[] } }[] }).features;
    expect(fills).toHaveLength(1);
    expect(fills[0].geometry.coordinates.length).toBeGreaterThan(1);
  });
});
