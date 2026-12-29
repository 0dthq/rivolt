import { describe, expect, it, vi } from "vitest";
import type { Map as MLMap } from "maplibre-gl";
import { hideForecast, showForecast } from "./forecastRadar";
import { hideRadar, showRadar } from "./radar";

vi.mock("../lib/config", async (orig) => ({ ...(await orig<typeof import("../lib/config")>()), tilesRadar: () => ({ url: "/r/{t}/{z}/{x}/{y}.png", minZoom: 3, maxZoom: 9 }) }));

// A map that refuses: what the preview's crash said, a source that is there although asking for it found none.
function refusing(over: Partial<Record<string, unknown>> = {}) {
  return {
    getSource: () => undefined,
    getLayer: () => undefined,
    getStyle: () => ({ layers: [] }),
    addSource: vi.fn(() => { throw new Error('Source "x" already exists.'); }),
    addLayer: vi.fn(),
    removeLayer: vi.fn(() => { throw new Error("refused"); }),
    removeSource: vi.fn(() => { throw new Error("refused"); }),
    ...over,
  };
}

describe.each([
  ["live radar", (m: MLMap) => showRadar(m, 1), hideRadar],
  ["forecast radar", (m: MLMap) => showForecast(m, "2027010100", 1), hideForecast],
] as const)("the %s layer", (_, show, hide) => {
  it("does not throw when the map refuses, and still adds the layer over a source that is there", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const map = refusing();
    expect(() => show(map as unknown as MLMap)).not.toThrow();
    expect(map.addLayer).toHaveBeenCalledTimes(1);
    expect(() => hide(refusing({ getLayer: () => ({}), getSource: () => ({}) }) as unknown as MLMap)).not.toThrow();
    warn.mockRestore();
  });

  it("adds nothing the second time", () => {
    const setTiles = vi.fn();
    const map = refusing({ getSource: () => ({ setTiles }), getLayer: () => ({}) });
    show(map as unknown as MLMap);
    expect(map.addSource).not.toHaveBeenCalled();
    expect(map.addLayer).not.toHaveBeenCalled();
    expect(setTiles).toHaveBeenCalledTimes(1);
  });
});
