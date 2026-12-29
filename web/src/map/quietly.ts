// quietly runs one step of drawing a map layer. A step the map refuses is logged and left out: a layer that cannot be drawn is missing from the
// map, it never takes the page down (a throw from a React effect reaches the page's error boundary and replaces the whole trip view).
export function quietly(step: () => void): void {
  try {
    step();
  } catch (e) {
    console.warn("map layer:", e instanceof Error ? e.message : e);
  }
}
