import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { styleURLs } from "./style";

const ORIGIN = "https://rivolt.test";

// A short drive and a long one, as the server's trimmed postcard route would carry them (polyline6).
function enc(points: [number, number][]): string {
  let prevLat = 0;
  let prevLon = 0;
  let out = "";
  const put = (v: number) => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    while (n >= 0x20) {
      out += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    out += String.fromCharCode(n + 63);
  };
  for (const [lat, lon] of points) {
    const la = Math.round(lat * 1e6);
    const lo = Math.round(lon * 1e6);
    put(la - prevLat);
    put(lo - prevLon);
    prevLat = la;
    prevLon = lo;
  }
  return out;
}

describe("shareBasemapStyle", () => {
  it("has no symbol layer, no glyphs, no sprite, no terrain, and reads only our own tile route", async () => {
    const { shareBasemapStyle } = await import("./shareBasemap");
    const style = shareBasemapStyle(ORIGIN, "/api/maps/tiles/us.pmtiles");
    expect(style.layers.length).toBeGreaterThan(0);
    for (const l of style.layers) expect(l.type, l.id).not.toBe("symbol");
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    expect(Object.keys(style.sources)).toEqual(["protomaps"]);
    expect(style.layers.some((l) => l.type === "hillshade" || l.type === "raster")).toBe(false);
    const urls = styleURLs(style);
    expect(urls).toEqual([`pmtiles://${ORIGIN}/api/maps/tiles/us.pmtiles`]);
  });
});

describe("paperBasemapStyle", () => {
  const paths: [number, number][][] = [[[34, -118], [35, -117]], [[36, -116], [37, -115]]];
  const make = async (glyphs: string) => (await import("./shareBasemap")).paperBasemapStyle(ORIGIN, "/api/maps/tiles/us.pmtiles", glyphs, paths);
  const bg = (s: { layers: { type: string; paint?: unknown }[] }) => (s.layers.find((l) => l.type === "background")!.paint as Record<string, string>)["background-color"];

  it("is light, and the dark card's style stays dark", async () => {
    const { shareBasemapStyle } = await import("./shareBasemap");
    expect(bg(await make(""))).toBe("#E9EBE6");
    expect(bg(shareBasemapStyle(ORIGIN, "/api/maps/tiles/us.pmtiles"))).toBe("#080B10");
  });
  it("without names has no symbol layer and no glyphs, and the route on top with its segments apart", async () => {
    const s = await make("");
    expect(s.layers.some((l) => l.type === "symbol")).toBe(false);
    expect(s.glyphs).toBeUndefined();
    expect(styleURLs(s)).toEqual([`pmtiles://${ORIGIN}/api/maps/tiles/us.pmtiles`]);
    expect(s.layers.at(-1)!.id).toBe("route");
    expect((s.sources.route as unknown as { data: { geometry: { coordinates: number[][][] } } }).data.geometry.coordinates).toEqual([[[-118, 34], [-117, 35]], [[-116, 36], [-115, 37]]]);
  });
  it("with names has only states and larger cities, over the route, from our own fonts", async () => {
    const s = await make("/api/maps/glyphs/{fontstack}/{range}.pbf");
    expect(s.layers.filter((l) => l.type === "symbol").map((l) => l.id)).toEqual(["places_locality", "places_region", "route-room", "frame-room"]);
    expect(s.layers.findIndex((l) => l.id === "route")).toBeLessThan(s.layers.findIndex((l) => l.type === "symbol"));
    expect(styleURLs(s).every((u) => u.replace("pmtiles://", "").startsWith(ORIGIN + "/"))).toBe(true);
    for (const l of s.layers) if (l.type === "symbol") expect(l.layout!["text-font"]).toEqual(["Noto Sans Medium"]);
  });
  it("keeps the water, borders and main roads", async () => {
    const ids = (await make("")).layers.map((l) => l.id);
    for (const id of ["water", "boundaries", "roads_highway", "roads_major"]) expect(ids).toContain(id);
  });
});

describe("renderShareBasemap", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("./loader");
    vi.doUnmock("./webgl");
    vi.doUnmock("../lib/config");
    document.body.innerHTML = "";
  });

  async function run(segments: string[], look?: { paper?: boolean; names?: boolean }, labels: string[] = []) {
    vi.resetModules(); // each run its own map
    let options: Record<string, unknown> | undefined;
    const given: Record<string, unknown> = {};
    class FakeMap {
      constructor(o: Record<string, unknown>) {
        options = o;
        const c = document.createElement("canvas");
        c.width = 20;
        c.height = 10;
        this.canvas = c;
      }
      canvas: HTMLCanvasElement;
      on() {}
      once(_e: string, f: () => void) {
        queueMicrotask(f);
      }
      getCanvas() {
        return this.canvas;
      }
      project([lon, lat]: [number, number]) {
        return { x: lon, y: lat };
      }
      // The place names the drawn frame carries, by layer.
      queryRenderedFeatures() {
        return ["roads_major", ...labels].map((l) => ({ layer: { id: l } }));
      }
      // The corners the names are kept inside of; the picture's pixels stand for degrees here, as in project.
      unproject([x, y]: [number, number]) {
        return { lng: x, lat: y };
      }
      getSource(id: string) {
        return { setData: (d: unknown) => (given[id] = d) };
      }
      remove() {}
    }
    vi.doMock("./loader", () => ({ loadMapLibre: async () => ({ Map: FakeMap }) }));
    vi.doMock("./webgl", () => ({ webglAvailable: () => true }));
    vi.doMock("../lib/config", () => ({ tilesPMTilesURL: () => "/api/maps/tiles/us.pmtiles", tilesGlyphsURL: () => "/api/maps/glyphs/{fontstack}/{range}.pbf" }));
    // jsdom has no 2d canvas; the picture copy is not what is under test.
    HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {} })) as never;
    const { renderShareBasemap } = await import("./shareBasemap");
    const out = await renderShareBasemap(segments, 920, 300, look);
    return { out, options: options!, given };
  }

  for (const [name, pts] of [
    ["a short drive", [[34.0, -118.0], [34.01, -118.01]]],
    ["a long drive", [[34.0, -118.0], [36.0, -115.0], [37.5, -112.0]]],
  ] as [string, [number, number][]][]) {
    it(`${name}: fitted with 10% padding, never past zoom 12, no controls, no markers, no network but the style's`, async () => {
      const { out, options } = await run([enc(pts)]);
      expect(out).not.toBeNull();
      expect(options.fitBoundsOptions.maxZoom).toBe(12);
      const pad = options.fitBoundsOptions.padding;
      expect(pad.left).toBeGreaterThanOrEqual(920 * 0.1);
      expect(pad.right).toBeGreaterThanOrEqual(920 * 0.1);
      expect(pad.top).toBeGreaterThanOrEqual(300 * 0.1);
      expect(pad.bottom).toBeGreaterThanOrEqual(300 * 0.1);
      expect(options.interactive).toBe(false);
      expect(options.attributionControl).toBe(false);
      expect(options.transformRequest).toBeUndefined();
      expect(options.style.layers.some((l: { type: string }) => l.type === "symbol")).toBe(false);
      expect(document.body.children.length).toBe(0); // the off-screen host is gone
    });
  }

  it("says it names places only when the drawn frame carries a name: open country has none", async () => {
    const seg = [enc([[34, -118], [35, -117]])];
    const named = async (names: boolean, labels: string[]) => (await run(seg, { paper: "light", names } as never, labels)).out!.named;
    expect(await named(true, [])).toBe(false);
    expect(await named(true, ["places_region"])).toBe(true);
    expect(await named(true, ["places_locality"])).toBe(true);
    expect(await named(false, [])).toBe(false);
  });

  it("keeps names inside the picture: the frame's edge takes its room before any name does", async () => {
    const seg = [enc([[34, -118], [35, -117]])];
    const { given } = await run(seg, { paper: "light", names: true } as never);
    expect((given.frame as { geometry: { coordinates: number[][] } }).geometry.coordinates).toEqual([[0, 0], [920, 0], [920, 300], [0, 300], [0, 0]]);
    expect((await run(seg, { paper: "light" })).given.frame).toBeUndefined();
  });

  it("keeps a gap between segments: two lines, never joined", async () => {
    const { out } = await run([enc([[34, -118], [34.1, -118.1]]), enc([[34.3, -118.3], [34.4, -118.4]])]);
    expect(out?.lines.length).toBe(2);
  });

  it("asks for the light style on paper, with a symbol layer only when names are wanted, and the dark one otherwise", async () => {
    const seg = [enc([[34, -118], [35, -117]])];
    const has = (o: Record<string, unknown>) => (o.style as { layers: { type: string }[] }).layers.some((l) => l.type === "symbol");
    const dark = await run(seg), plain = await run(seg, { paper: "light" }), named = await run(seg, { paper: "light", names: true });
    expect([dark, plain, named].map((r) => r.out!.paper)).toEqual([false, "light", "light"]);
    expect([dark, plain, named].map((r) => has(r.options))).toEqual([false, false, true]);
    expect([dark, plain, named].map((r) => r.out!.lines.length)).toEqual([1, 0, 0]); // on paper the route is in the picture already
  });

  it("returns null with no tile archive", async () => {
    vi.doMock("../lib/config", () => ({ tilesPMTilesURL: () => "" }));
    vi.doMock("./webgl", () => ({ webglAvailable: () => true }));
    const { renderShareBasemap } = await import("./shareBasemap");
    expect(await renderShareBasemap([enc([[1, 1], [2, 2]])], 100, 100)).toBeNull();
  });
});

describe("paperBasemapStyle with a way there and back", () => {
  const paths: [number, number][][] = [[[34, -118], [35, -117]], [[35, -117], [34, -118]]];
  const make = async (ways: ("out" | "back" | "")[]) => (await import("./shareBasemap")).paperBasemapStyle(ORIGIN, "/api/maps/tiles/us.pmtiles", "", paths, ways);

  it("draws one line per way with arrows over it", async () => {
    const s = await make(["out", "back"]);
    const data = (s.sources.route as { data: { features: { properties: { way: string } }[] } }).data;
    expect(data.features.map((f) => f.properties.way)).toEqual(["out", "back"]);
    expect(s.layers.map((l) => l.id).slice(-2)).toEqual(["route", "route-arrows"]);
  });

  it("is the plain line when the trip has only one way", async () => {
    const plain = await (await import("./shareBasemap")).paperBasemapStyle(ORIGIN, "/api/maps/tiles/us.pmtiles", "", paths);
    expect(await make(["out", "out"])).toEqual(plain);
  });
});
