import { describe, expect, it } from "vitest";
import { drawRoute } from "./shareCard";

describe("drawRoute", () => {
  // Round caps left on the canvas pushed a dot of the receipt's dotted leader out past the labels.
  it("leaves the caller's line style as it found it", () => {
    let state: Record<string, unknown> = { lineCap: "butt", lineJoin: "miter", lineWidth: 1, strokeStyle: "#000000" };
    const saved: Record<string, unknown>[] = [];
    const g = new Proxy({} as CanvasRenderingContext2D, {
      get: (_, k: string) => {
        if (k === "save") return () => saved.push({ ...state });
        if (k === "restore") return () => (state = saved.pop() ?? state);
        return k in state ? state[k] : () => {};
      },
      set: (_, k: string, v) => ((state[k] = v), true),
    });
    const before = { ...state };
    drawRoute(g, [[[40, -105], [39, -104]]], 0, 0, 100, 100);
    expect(state).toEqual(before);
  });
});
