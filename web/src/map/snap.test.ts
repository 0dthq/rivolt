import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/config", () => ({
  ensureConfig: () => Promise.resolve(),
  valhallaBase: () => "/api/maps/valhalla",
}));

import { pathLengthM } from "../lib/trace";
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

  it("fills a hole of 900 m too, and counts it", async () => {
    roads(0);
    const plan = await snapToRoads(holed(900, 60), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "filled", "matched"]);
    expect(plan!.filledShare).toBeGreaterThan(0.3);
  });

  it("leaves it unfilled when the road could not have been driven in the recorded time", async () => {
    roads(1200);
    // 1.2 km in 47 s; the road across is 2.7 km, which would take 57 m/s.
    const plan = await snapToRoads(holed(1110, 40), new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["matched", "unfilled", "matched"]);
  });
});

// The start and end pins carry a time of our own making: it says nothing about how fast a road from them could be driven.
describe("snapToRoads from a pin", () => {
  it("fills the hole after the pin whatever the pin's made-up time says", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        const line = (b.shape ?? b.locations).map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
        if (url.endsWith("/route")) {
          const [a, z] = line;
          return { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6([a, [a[0] + 1300 / 111195, (a[1] + z[1]) / 2], z]) }] } }) };
        }
        return { ok: true, json: async () => ({ code: "Ok", matchings: [{ geometry: encode6(line), confidence: 1 }], tracepoints: line.map(() => ({ matchings_index: 0 })) }) };
      }),
    );
    // 1.5 km from the pin to the first position, the road across 3 km, the pin's time 60 s before.
    const rest = road().map((p) => ({ ...p, lon: p.lon + 1500 / M_PER_DEG_LON }));
    const pin = { lat: LAT0, lon: LON0, t: (rest[0].t as number) - 60, pin: true };
    const plan = await snapToRoads([pin, ...rest], new AbortController().signal);
    expect(plan!.parts.map((p) => p.kind)).toEqual(["filled", "matched"]);
  });
});

describe("snapToRoads at a pin", () => {
  // The router's road goes `south` metres off the straight line, half way.
  const routed = (south: number) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        const line = (b.shape ?? b.locations).map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
        if (url.endsWith("/route")) {
          const [a, z] = line;
          return { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6([a, [a[0] - south / 111195, (a[1] + z[1]) / 2], z]) }] } }) };
        }
        return { ok: true, json: async () => ({ code: "Ok", matchings: [{ geometry: encode6(line), confidence: 1 }], tracepoints: line.map(() => ({ matchings_index: 0 })) }) };
      }),
    );
  const kinds = async (pts: SnapPoint[]) => (await snapToRoads(pts, new AbortController().signal))!.parts.map((p) => p.kind);
  const from = (metres: number) => road().map((p) => ({ ...p, lon: p.lon + metres / M_PER_DEG_LON }));

  it("draws no solid line to a pin more than 2 km from the first position", async () => {
    routed(0);
    const rest = from(2100);
    expect(await kinds([{ lat: LAT0, lon: LON0, t: (rest[0].t as number) - 60, pin: true }, ...rest])).toEqual(["unfilled", "matched"]);
  });

  // The stored start is often the first position itself: the hole after it is still judged by the recorded time.
  it("keeps the speed check when the pin is the first position", async () => {
    routed(1209); // about 2.7 km of road for 1.2 km, driven in 47 s: too fast
    const rest = from(1200);
    const first = { lat: LAT0, lon: LON0, t: (rest[0].t as number) - 47 };
    expect(await kinds([{ ...first, t: first.t - 60, pin: true }, first, ...rest])).toEqual(["unfilled", "matched"]);
  });
});

// Where positions were recorded, the line follows them: the router only fills where there are none.
describe("snapToRoads where the matcher leaves recorded positions out", () => {
  const at = (x: number, y = 0): [number, number] => [LAT0 + y / 111195, LON0 + x / M_PER_DEG_LON];
  const drive = (xy: [number, number][]): SnapPoint[] => xy.map(([x, y], i) => ({ lat: at(x, y)[0], lon: at(x, y)[1], t: 1_000_000 + i * 6 }));
  // The matcher answers with the given lines and says which each point went to; the router takes a road 500 m south.
  function match(lines: [number, number][][], index: (i: number, n: number) => number | null, south = 500) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        if (url.endsWith("/route")) {
          const [a, z] = b.locations.map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
          return { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6([a, [a[0] - south / 111195, a[1]], z]) }] } }) };
        }
        const n = b.shape.length;
        const tracepoints = b.shape.map((_: unknown, i: number) => (index(i, n) === null ? null : { matchings_index: index(i, n) }));
        return { ok: true, json: async () => ({ code: "Ok", matchings: lines.map((l) => ({ geometry: encode6(l), confidence: 1 })), tracepoints }) };
      }),
    );
  }
  const ys = (parts: { coords: [number, number][] }[]) => parts.flatMap((p) => p.coords.map((c) => Math.round((c[0] - LAT0) * 111195)));
  const along = (from: number, to: number, y: number): [number, number][] => Array.from({ length: (to - from) / 100 + 1 }, (_, i) => [from + i * 100, y]);

  it("draws them as recorded when they are off the road", async () => {
    const field: [number, number][] = [[3000, 100], [3000, 200], [3000, 300], ...along(3100, 3900, 400), [4000, 300], [4000, 200], [4000, 100]];
    const pts = [...along(0, 3000, 0), ...field, ...along(4000, 7000, 0)];
    const first = 31;
    const last = first + field.length;
    match([[at(0), at(3000)], [at(4000), at(7000)]], (i) => (i < first ? 0 : i < last ? null : 1));
    const plan = await snapToRoads(drive(pts), new AbortController().signal);
    expect(Math.max(...ys(plan!.parts))).toBe(400);
    expect(Math.min(...ys(plan!.parts))).toBeGreaterThan(-5);
    expect(plan!.parts.map((p) => p.kind)).not.toContain("filled");
  });

  it("joins a short break between two matches without asking the router", async () => {
    match([[at(0), at(2000)], [at(2100), at(4000)]], (i) => (i <= 20 ? 0 : 1), 150);
    const plan = await snapToRoads(drive(along(0, 4000, 0)), new AbortController().signal);
    expect(Math.min(...ys(plan!.parts))).toBeGreaterThan(-5);
    expect(plan!.parts.map((p) => p.kind)).not.toContain("filled");
  });

  it("draws the whole of an out and back with a hole on the way back", async () => {
    const out = along(0, 9000, 0);
    const back = [...along(3900, 9000, 0).reverse(), ...along(0, 3000, 0).reverse()];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        const b = JSON.parse(init.body);
        const line = (b.shape ?? b.locations).map((p: { lat: number; lon: number }) => [p.lat, p.lon] as [number, number]);
        return url.endsWith("/route")
          ? { ok: true, json: async () => ({ trip: { legs: [{ shape: encode6(line) }] } }) }
          : { ok: true, json: async () => ({ code: "Ok", matchings: [{ geometry: encode6(line), confidence: 1 }], tracepoints: line.map(() => ({ matchings_index: 0 })) }) };
      }),
    );
    const plan = await snapToRoads(drive([...out, ...back.slice(1)]).map((p, i) => ({ ...p, t: 1_000_000 + i * 6 + (i > 141 ? 60 : 0) })), new AbortController().signal);
    const drawn = plan!.parts.reduce((n, p) => n + pathLengthM(p.coords.map(([lat, lon]) => ({ lat, lon }))), 0);
    expect(Math.round(drawn / 100)).toBe(180);
  });
});
