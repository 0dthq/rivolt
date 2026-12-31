import type { Map as MLMap } from "maplibre-gl";
import { describe, expect, it, vi } from "vitest";
import { inLanes, layWayRoute, setTurnRoute, turnRouteBottom, type WayLeg } from "./wayRoute";
import { distTo, type Px } from "./ways";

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
    removeLayer: (id: string) => layers.delete(id),
    moveLayer: () => {},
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

describe("setTurnRoute", () => {
  // Made-up road: 2 km north and most of the way back, a point every 100 m or so.
  const north: [number, number][] = Array.from({ length: 21 }, (_, i) => [32 + i * 0.0009, -96]);
  const andBack: [number, number][] = [...north, ...[...north].reverse().slice(1, 15)];
  const draw = (map: MLMap, track: [number, number][]) => setTurnRoute(map, track, "#123456", [], "dark", undefined, true);

  it("draws one line until the track turns back, then two lanes with arrows, and one line again for a new track", () => {
    const { map, sources, layers } = fakeMap();
    draw(map, north);
    expect(inLanes(map)).toBe(false);
    expect([...layers]).toContain("rivolt-track-glow");
    expect(turnRouteBottom(map)).toBe("rivolt-track-glow");

    draw(map, andBack);
    expect(inLanes(map)).toBe(true);
    expect([...layers]).not.toContain("rivolt-track-glow");
    expect([...layers]).toEqual(expect.arrayContaining(["rivolt-track-main", "rivolt-way-line-1", "rivolt-way-arrows"]));
    expect((sources.get("rivolt-way-arrows")!.data as { features: unknown[] }).features.length).toBeGreaterThan(0);
    expect(turnRouteBottom(map)).toBe("rivolt-way-casing-0");

    draw(map, [...north]);
    expect(inLanes(map)).toBe(false);
    expect([...layers].filter((id) => id.startsWith("rivolt-way"))).toEqual([]);
    expect([...layers]).toEqual(expect.arrayContaining(["rivolt-track-glow", "rivolt-track-casing", "rivolt-track-main"]));
  });
});
