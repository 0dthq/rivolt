import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/config", () => ({
  ensureConfig: () => Promise.resolve(),
  valhallaBase: () => "/api/maps/valhalla",
}));

import { farRunOf, snapToRoads, type SnapPoint } from "./snap";

// Synthetic, not a recorded drive: a straight road east at ~13 m/s with a 60 s stop at a light halfway, one sample every 7 s.
const LAT0 = 40;
const LON0 = -100;
const M_PER_DEG_LON = 111320 * Math.cos((LAT0 * Math.PI) / 180);
function road(): SnapPoint[] {
  const pts: SnapPoint[] = [];
  let x = 0;
  let t = 1_000_000;
  for (let i = 0; i < 24; i++) {
    pts.push({ lat: LAT0, lon: LON0 + x / M_PER_DEG_LON, t, s: 30 });
    if (i === 11) t += 60; // the light: a dwell of a minute, the truck creeps 15 m
    else t += 7;
    x += i === 11 ? 15 : 90;
  }
  return pts;
}

function encode6(coords: [number, number][]): string {
  let out = "";
  let pl = 0;
  let po = 0;
  const enc = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = "";
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const [la, lo] of coords) {
    const a = Math.round(la * 1e6);
    const o = Math.round(lo * 1e6);
    out += enc(a - pl) + enc(o - po);
    pl = a;
    po = o;
  }
  return out;
}

let bodies: { shape: { lat: number; lon: number; time?: number }[]; trace_options: { search_radius: number } }[];
let distanceAt: ((radius: number, i: number) => number) | undefined;
let reply: (shape: { lat: number; lon: number }[]) => [number, number][];

beforeEach(() => {
  bodies = [];
  distanceAt = undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      const b = JSON.parse(init.body);
      bodies.push(b);
      const geom = reply(b.shape);
      return {
        ok: true,
        json: async () => ({
          code: "Ok",
          matchings: [{ geometry: encode6(geom), confidence: 1 }],
          tracepoints: b.shape.map((_: unknown, i: number) => ({
            matchings_index: 0,
            ...(distanceAt ? { distance: distanceAt(b.trace_options.search_radius, i) } : {}),
          })),
        }),
      };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("snapToRoads", () => {
  it("gives the matcher a time axis without the stop's dwell", async () => {
    reply = (shape) => shape.map((p) => [p.lat, p.lon]);
    await snapToRoads(road(), new AbortController().signal);
    const shape = bodies[0].shape;
    for (let i = 1; i < shape.length; i++) {
      const dt = (shape[i].time as number) - (shape[i - 1].time as number);
      const dLon = (shape[i].lon - shape[i - 1].lon) * M_PER_DEG_LON;
      // A minute spent 15 m further on is time the matcher could spend on a loop round the block.
      expect(dt > 10 && dLon < 30, `step ${i}: ${dt} s for ${dLon.toFixed(0)} m`).toBe(false);
    }
    expect(shape.length).toBe(24);
  });

  it("draws the recorded trace when the match invents a detour", async () => {
    // The matcher answers with the road plus a ~1 km loop into a side street.
    reply = (shape) => {
      const line = shape.map((p) => [p.lat, p.lon] as [number, number]);
      const at = Math.floor(line.length / 2);
      const [la, lo] = line[at];
      const loop: [number, number][] = [
        [la - 0.004, lo],
        [la - 0.004, lo + 0.004],
        [la, lo + 0.004],
      ];
      return [...line.slice(0, at + 1), ...loop, ...line.slice(at + 1)];
    };
    const plan = await snapToRoads(road(), new AbortController().signal);
    expect(plan).not.toBeNull();
    expect(plan!.parts.every((p) => p.kind === "raw")).toBe(true);
  });

  it("keeps a faithful match", async () => {
    reply = (shape) => shape.map((p) => [p.lat + 0.00002, p.lon]);
    const plan = await snapToRoads(road(), new AbortController().signal);
    expect(plan!.parts.some((p) => p.kind === "matched")).toBe(true);
  });

  it("retries with a tighter radius when the matcher moves a run of points far", async () => {
    reply = (shape) => shape.map((p) => [p.lat, p.lon]);
    // At the wide radius points 10-13 snap 80 m away (a side-street loop); at 50 m the matcher stays on the road.
    distanceAt = (radius, i) => (radius > 50 && i >= 10 && i <= 13 ? 80 : 3);
    const plan = await snapToRoads(road(), new AbortController().signal);
    expect(bodies.map((b) => b.trace_options.search_radius)).toEqual([100, 50]);
    expect(plan!.parts.some((p) => p.kind === "matched")).toBe(true);
  });

  it("does not retry for a short far run or a clean match", async () => {
    reply = (shape) => shape.map((p) => [p.lat, p.lon]);
    distanceAt = (_r, i) => (i === 10 || i === 11 ? 80 : 3);
    await snapToRoads(road(), new AbortController().signal);
    expect(bodies).toHaveLength(1);
  });

  it("keeps the first match when the retry is no better", async () => {
    reply = (shape) => shape.map((p) => [p.lat, p.lon]);
    distanceAt = (_r, i) => (i >= 10 && i <= 13 ? 80 : 3);
    const plan = await snapToRoads(road(), new AbortController().signal);
    expect(bodies).toHaveLength(2);
    expect(plan!.parts.some((p) => p.kind === "matched")).toBe(true);
  });
});

describe("farRunOf", () => {
  it("finds the longest run over 40 m", () => {
    const d = [3, 50, 60, 3, 41, 90, 70, 45, 3].map((distance) => ({ distance }));
    expect(farRunOf(d)).toBe(4);
    expect(farRunOf([null, { distance: 41 }, null, {}])).toBe(1);
  });
});

// The road with a stretch never recorded: positions 0-7, then nothing until `skip` metres further on.
function holed(skip: number, seconds: number): SnapPoint[] {
  const pts = road().slice(0, 16);
  return pts.map((p, i) => (i < 8 ? p : { ...p, lon: p.lon + skip / M_PER_DEG_LON, t: (p.t as number) + seconds }));
}

describe("snapToRoads across a hole", () => {
  // /route answers with a road from one end to the other through `bend`, /trace_route with the points it was given.
  function roads(bend: number) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        if (url.endsWith("/route")) {
          const [a, z] = b.locations;
          const mid: [number, number] = [(a.lat + z.lat) / 2 + bend / 111111, (a.lon + z.lon) / 2];
          return { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6([[a.lat, a.lon], mid, [z.lat, z.lon]]) }] } }) };
        }
        return {
          ok: true,
          json: async () => ({ code: "Ok", matchings: [{ geometry: encode6(b.shape.map((p: { lat: number; lon: number }) => [p.lat, p.lon])), confidence: 1 }], tracepoints: b.shape.map(() => ({ matchings_index: 0 })) }),
        };
      }),
    );
  }

  it("fills it from roads, in drive order, and counts it", async () => {
    roads(100);
    const plan = await snapToRoads(holed(5000, 200), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "filled", "matched"]);
    const [before, fill, after] = plan!.parts;
    expect(fill.coords[0]).toEqual(before.coords.at(-1));
    expect(fill.coords.at(-1)).toEqual(after.coords[0]);
    expect(plan!.filledShare).toBeGreaterThan(0.7);
  });

  it("leaves it unfilled when the road route goes far out of the way", async () => {
    roads(20000);
    const plan = await snapToRoads(holed(5000, 200), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "unfilled", "matched"]);
  });

  it("gives the matcher a short step at road speed in one piece", async () => {
    roads(0);
    const plan = await snapToRoads(holed(900, 30), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched"]);
    expect(plan!.filledShare).toBeGreaterThan(0.3);
  });
});

// The matcher answers a short hole with a road of its own, and on a long drive the whole-trace ratio guard cannot see it.
describe("snapToRoads where the matcher bridges a hole", () => {
  // 200 positions 90 m apart along the road, nothing between position 99 and `skip` metres further on.
  function long(skip: number): SnapPoint[] {
    return Array.from({ length: 200 }, (_, i) => ({ lat: LAT0, lon: LON0 + (i * 90 + (i >= 100 ? skip : 0)) / M_PER_DEG_LON, t: 1_000_000 + i * 7 + (i >= 100 ? 30 : 0), s: 30 }));
  }
  // The matcher follows the points but crosses the hole by way of `matcherBend` metres to the north, the router by way of `routerBend`.
  function roads(matcherBend: number, routerBend: number) {
    const bent = (a: [number, number], z: [number, number], bend: number): [number, number] => [(a[0] + z[0]) / 2 + bend / 111111, (a[1] + z[1]) / 2];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        if (url.endsWith("/route")) {
          const [a, z] = b.locations.map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
          return { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6([a, bent(a, z, routerBend), z]) }] } }) };
        }
        const line = b.shape.map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
        const at = line.findIndex((p: [number, number], i: number) => i > 0 && (p[1] - line[i - 1][1]) * M_PER_DEG_LON > 500);
        const geom = at < 0 ? line : [...line.slice(0, at), bent(line[at - 1], line[at], matcherBend), ...line.slice(at)];
        return { ok: true, json: async () => ({ code: "Ok", matchings: [{ geometry: encode6(geom), confidence: 1 }], tracepoints: b.shape.map(() => ({ matchings_index: 0 })) }) };
      }),
    );
  }
  const northmost = (c: [number, number][]) => Math.max(...c.map((p) => (p[0] - LAT0) * 111111));

  it("leaves the hole unfilled when no road across it is short", async () => {
    roads(1500, 1500);
    const plan = await snapToRoads(long(900), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "unfilled", "matched"]);
    for (const p of plan!.parts) expect(northmost(p.coords)).toBeLessThan(10);
  });

  it("takes the router's short road over the matcher's long one", async () => {
    roads(1500, 100);
    const plan = await snapToRoads(long(900), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "filled", "matched"]);
    expect(northmost(plan!.parts[1].coords)).toBeLessThan(110);
  });

  it("keeps a road that bends a little across the hole", async () => {
    roads(300, 300);
    const plan = await snapToRoads(long(900), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched"]);
  });
});
