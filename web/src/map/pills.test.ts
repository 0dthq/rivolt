import { describe, expect, it } from "vitest";
import type { Map as MLMap } from "maplibre-gl";
import { lineRunsUpAndDown, startPillText, placeClearPill, pillAwayFromLine, pillBox, pillImage, pillSide, placePills, placeStopPill } from "./pills";

// A map stand-in: a 400 px wide view where longitude 0..1 maps to x 0..400 and latitude 0..1 to y 300..0.
const fakeMap = { getContainer: () => ({ clientWidth: 400 }), project: ([lon, lat]: [number, number]) => ({ x: lon * 400, y: 300 - lat * 300 }) } as unknown as MLMap;

describe("placePills", () => {
  it("puts each pill on the side of its pin with more room", () => {
    const p = placePills(fakeMap, [0.2, 0.1], [0.8, 0.9]);
    expect(p.start.anchor).toBe("left"); // pin in the left half: the pill extends right
    expect(p.start.offset[0]).toBeGreaterThan(0);
    expect(p.end.anchor).toBe("right"); // pin in the right half: the pill extends left
    expect(p.end.offset[0]).toBeLessThan(0);
  });
  it("stacks the start above its pin and the end below when both are on one side and close", () => {
    const p = placePills(fakeMap, [0.8, 0.5], [0.82, 0.49]);
    expect(p.start.anchor).toBe("bottom-right");
    expect(p.end.anchor).toBe("top-right");
  });
  it("leaves them apart when the pins are far apart on one side", () => {
    const p = placePills(fakeMap, [0.8, 0.1], [0.8, 0.9]);
    expect(p.start.anchor).toBe("right");
    expect(p.end.anchor).toBe("right");
  });
});

describe("pillImage", () => {
  it("is null without a 2D canvas (jsdom), never a throw", () => {
    expect(pillImage("Start 8:13 PM", "dark")).toBeNull();
  });
});

describe("pillSide", () => {
  it("extends a pill from the pin toward the side of the view with room", () => {
    expect(pillSide(fakeMap, [0.2, 0.5])).toEqual({ anchor: "left", offset: [16, 0] });
    expect(pillSide(fakeMap, [0.8, 0.5])).toEqual({ anchor: "right", offset: [-16, 0] });
  });
});

describe("pillAwayFromLine", () => {
  it("goes on the side away from where the line leaves the pin, and off the line's height", () => {
    // Pin mid-view, the line runs off to the right and down: the pill extends left (anchor "right") and is lifted.
    expect(pillAwayFromLine({ x: 200, y: 100 }, { x: 260, y: 160 }, 400)).toEqual({ anchor: "right", offset: [-16, -6] });
    // The line runs left and up: the pill extends right and is lowered.
    expect(pillAwayFromLine({ x: 200, y: 100 }, { x: 140, y: 40 }, 400)).toEqual({ anchor: "left", offset: [16, 6] });
  });
  it("keeps to the side with more room when the line is straight up or down, or has no neighbour", () => {
    expect(pillAwayFromLine({ x: 100, y: 100 }, { x: 102, y: 200 }, 400).anchor).toBe("left");
    expect(pillAwayFromLine({ x: 300, y: 100 }, null, 400)).toEqual({ anchor: "right", offset: [-16, 0] });
  });
  it("with no room on the away side it goes above or below the pin, along the roomy side, clear of a level line", () => {
    // The line goes right from a pin 60 px from the left edge, level: a pill left of it would run off the view, and one to the right would lie along
    // the line. It goes above the pin, extending right.
    expect(pillAwayFromLine({ x: 60, y: 100 }, { x: 120, y: 100 }, 400)).toEqual({ anchor: "bottom-left", offset: [4, -10] });
    // The mirror: the end of a west-to-east route at the right edge, the line arriving from the left.
    expect(pillAwayFromLine({ x: 360, y: 100 }, { x: 300, y: 100 }, 400)).toEqual({ anchor: "bottom-right", offset: [-4, -10] });
    // A line that leaves upward puts the pill below.
    expect(pillAwayFromLine({ x: 60, y: 100 }, { x: 120, y: 40 }, 400)).toEqual({ anchor: "top-left", offset: [4, 10] });
  });
});

describe("pillBox", () => {
  it("puts a pill's anchored corner or edge at the pin moved by the offset", () => {
    const s = { w: 100, h: 20 };
    expect(pillBox({ x: 200, y: 100 }, "left", [16, 0], s)).toEqual({ x0: 216, y0: 90, x1: 316, y1: 110 });
    expect(pillBox({ x: 200, y: 100 }, "right", [-16, 0], s)).toEqual({ x0: 84, y0: 90, x1: 184, y1: 110 });
    expect(pillBox({ x: 200, y: 100 }, "bottom-left", [4, -10], s)).toEqual({ x0: 204, y0: 70, x1: 304, y1: 90 });
    expect(pillBox({ x: 200, y: 100 }, "top-right", [-4, 10], s)).toEqual({ x0: 96, y0: 110, x1: 196, y1: 130 });
  });
});

describe("placeStopPill", () => {
  const size = { w: 110, h: 23 };
  const view = { w: 360, h: 460 };
  const pin = { x: 180, y: 230 };
  const usual = { anchor: "left", offset: [16, 0] as [number, number] };
  it("keeps its usual side when that is clear", () => {
    expect(placeStopPill(pin, size, usual, [], view)).toEqual(usual);
  });
  it("takes the other side when the usual one is taken", () => {
    // An end pill sits where the usual (right) side would be.
    const taken = [pillBox(pin, "left", [16, 0], { w: 100, h: 23 })];
    expect(placeStopPill(pin, size, usual, taken, view)).toEqual({ anchor: "right", offset: [-16, 0] });
  });
  it("goes below, then above, the pin when both sides are taken (a level line with the end pills above it)", () => {
    const taken = [pillBox(pin, "left", [16, 0], { w: 100, h: 23 }), pillBox(pin, "right", [-16, 0], { w: 100, h: 23 })];
    expect(placeStopPill(pin, size, usual, taken, view)).toEqual({ anchor: "top-left", offset: [4, 18] });
    const withBelow = [...taken, pillBox(pin, "top-left", [4, 12], size)];
    expect(placeStopPill(pin, size, usual, withBelow, view)).toEqual({ anchor: "bottom-left", offset: [4, -18] });
  });
  it("is dropped (null) when no place clears everything or stays in the view", () => {
    const everywhere = [{ x0: 0, y0: 0, x1: 360, y1: 460 }];
    expect(placeStopPill(pin, size, usual, everywhere, view)).toBeNull();
    // A pin at the right edge: the usual side (right) runs out of the view, and the left one is used.
    expect(placeStopPill({ x: 350, y: 230 }, size, usual, [], view)).toEqual({ anchor: "right", offset: [-16, 0] });
  });
});

describe("lineRunsUpAndDown, placeStopPill, over its own pin (the planner's stops)", () => {
  const size = { w: 118, h: 23 };
  const view = { w: 390, h: 500 };
  const usual = { anchor: "left", offset: [16, 0] as [number, number] };
  const above = { anchor: "bottom", offset: [0, -18] };
  const below = { anchor: "top", offset: [0, 18] };
  const boxOf = (pin: { x: number; y: number }, at: { anchor: string; offset: number[] }) => pillBox(pin, at.anchor, at.offset as [number, number], size);

  it("centres each of two neighbouring stops' labels over its own pin", () => {
    const right = { x: 242, y: 250 }, left = { x: 113, y: 250 };
    const first = placeStopPill(right, size, usual, [], view, true)!;
    expect(first).toEqual(above);
    expect(placeStopPill(left, size, usual, [boxOf(right, first)], view, true)).toEqual(above);
  });
  it("goes below only when above is taken, and beside the pin only when both are", () => {
    const pin = { x: 180, y: 230 };
    expect(placeStopPill(pin, size, usual, [boxOf(pin, above)], view, true)).toEqual(below);
    expect(placeStopPill(pin, size, usual, [boxOf(pin, above), boxOf(pin, below)], view, true)).toEqual(usual);
    expect(placeStopPill(pin, size, usual, [{ x0: 0, y0: 0, x1: 390, y1: 500 }], view, true)).toBeNull();
  });
  it("takes a corner rather than lose the label", () => {
    const pin = { x: 40, y: 230 };
    // Too near the edge to centre on, and a neighbour's label and pin fill the right of it.
    const neighbour = [{ x0: 58, y0: 219, x1: 200, y1: 241 }];
    expect(placeStopPill(pin, size, usual, neighbour, view, true)).toEqual({ anchor: "top-left", offset: [4, 18] });
  });
  it("stands beside a pin too near the view's edge to centre on", () => {
    expect(placeStopPill({ x: 30, y: 230 }, size, usual, [], view, true)).toEqual(usual);
  });
  it("goes below its pin where above would cover an end's label", () => {
    const pin = { x: 180, y: 230 };
    const end = { x0: 100, y0: 180, x1: 190, y1: 205 };
    expect(placeStopPill(pin, size, usual, [end], view, true)).toEqual(below);
  });
  it("neither overlaps nor swaps the labels of two stops close together", () => {
    const a = { x: 200, y: 250 }, b = { x: 160, y: 250 };
    const pins = [a, b].map((p) => ({ x0: p.x - 14, y0: p.y - 14, x1: p.x + 14, y1: p.y + 14 }));
    const first = placeStopPill(a, size, usual, [pins[1]], view, true)!;
    const second = placeStopPill(b, size, usual, [pins[0], boxOf(a, first)], view, true)!;
    expect([first, second]).toEqual([above, below]); // each still centred on its own pin
  });
  it("stands beside its pin where the line runs up and down: right first, then left", () => {
    const right = { anchor: "left", offset: [16, 0] }, left = { anchor: "right", offset: [-16, 0] };
    const pin = { x: 195, y: 230 };
    // The side with more room is the left here, and right still comes first.
    const usualLeft = { anchor: "right", offset: [-16, 0] as [number, number] };
    expect(placeStopPill(pin, size, usualLeft, [], view, true, true)).toEqual(right);
    expect(placeStopPill(pin, size, usual, [boxOf(pin, right)], view, true, true)).toEqual(left);
    expect(placeStopPill(pin, size, usual, [boxOf(pin, right), boxOf(pin, left)], view, true, true)).toEqual(above);
  });
  it("gives two stops close together on an up-and-down line a side each", () => {
    const a = { x: 195, y: 250 }, b = { x: 195, y: 232 };
    const first = placeStopPill(a, size, usual, [], view, true, true)!;
    const second = placeStopPill(b, size, usual, [boxOf(a, first)], view, true, true)!;
    expect([first.anchor, second.anchor]).toEqual(["left", "right"]);
  });
});

describe("lineRunsUpAndDown", () => {
  const flat = (p: [number, number]) => ({ x: p[1] * 100, y: -p[0] * 100 }); // 100 px a degree, north up
  const at = (path: [number, number][], pin: [number, number]) => lineRunsUpAndDown(path, pin, flat, 23);
  it("says yes for a line steeper than 45°, no for a flatter one", () => {
    expect(at([[0, 0], [2, 0.1]], [1, 0.05])).toBe(true);
    expect(at([[0, 0], [0.1, 2]], [0.05, 1])).toBe(false);
    expect(at([[0, 0], [1.2, 1]], [0.6, 0.5])).toBe(true);
    expect(at([[0, 0], [1, 1.2]], [0.5, 0.6])).toBe(false);
  });
  it("looks only near the pin", () => {
    // North for two degrees, then east for ten.
    expect(at([[0, 0], [2, 0], [2, 10]], [1, 0])).toBe(true);
    expect(at([[0, 0], [2, 0], [2, 10]], [2, 5])).toBe(false);
  });
  it("is not undone by a spur the line takes out to a charger and back", () => {
    expect(at([[0, 0], [1, 0], [2, 0], [1, 0], [1, 0]], [2, 0])).toBe(true);
  });
  it("says no without a line", () => {
    expect(at([], [1, 1])).toBe(false);
  });
});

describe("startPillText", () => {
  it("says both times on a loop (one pin), the start alone otherwise", () => {
    expect(startPillText(true, "9:23 PM", "11:28 PM")).toBe("9:23 PM → 11:28 PM");
    expect(startPillText(false, "9:23 PM", "11:28 PM")).toBe("9:23 PM");
    expect(startPillText(true, "9:23 PM", "")).toBe("9:23 PM");
  });
});

describe("placeClearPill", () => {
  const pin = { x: 200, y: 200 }, size = { w: 100, h: 24 }, view = { w: 390, h: 400 };
  const along = (dx: number, dy: number): [number, number][] => [[pin.x, pin.y], [pin.x + dx, pin.y + dy]];

  it("takes the first side no line runs on: right, left, above, below", () => {
    expect(placeClearPill(pin, size, [], view, [])).toEqual({ anchor: "left", offset: [16, 0] });
    expect(placeClearPill(pin, size, [], view, [along(160, 0)])).toEqual({ anchor: "right", offset: [-16, 0] });
    expect(placeClearPill(pin, size, [], view, [along(160, 0), along(-160, 0)])).toEqual({ anchor: "bottom", offset: [0, -18] });
    expect(placeClearPill(pin, size, [], view, [along(160, 0), along(-160, 0), along(0, -160)])).toEqual({ anchor: "top", offset: [0, 18] });
  });

  it("takes the side covering least when a line runs on every one", () => {
    // A star of long lines, and one short stub to the left: the left covers least.
    const star = [along(160, 0), along(0, -160), along(0, 160), along(150, 150), along(150, -150), along(-150, 150), along(-150, -150), along(-30, 0)];
    // Another label farther left, so no free map out there either.
    expect(placeClearPill(pin, size, [{ x0: 0, y0: 180, x1: 78, y1: 220 }], view, star)).toEqual({ anchor: "right", offset: [-16, 0] });
  });

  it("goes farther from the pin rather than lie on a line while there is free map", () => {
    // Lines just above, below and on both sides of the pin, none reaching far.
    const near: [number, number][][] = [along(120, 0), along(-120, 0), [[80, 182], [320, 182]], [[80, 218], [320, 218]]];
    const at = placeClearPill(pin, size, [], view, near);
    const b = pillBox(pin, at.anchor, at.offset, size);
    expect(near.some(([[x0, y0], [x1]]) => y0 > b.y0 - 3 && y0 < b.y1 + 3 && Math.max(x0, x1) > b.x0 && Math.min(x0, x1) < b.x1)).toBe(false);
  });

  it("keeps off other labels and inside the view", () => {
    expect(placeClearPill(pin, size, [{ x0: 216, y0: 188, x1: 316, y1: 212 }], view, [])).toEqual({ anchor: "right", offset: [-16, 0] });
    expect(placeClearPill({ x: 360, y: 200 }, size, [], view, [])).toEqual({ anchor: "right", offset: [-16, 0] });
  });
});
