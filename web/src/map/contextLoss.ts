// A browser drops a background page's WebGL context (phones do). MapLibre then has no style until the context is back, and addSource on such a map
// makes an empty one, whose style.load draws our sources before the call that made it adds them again: 'Source ... already exists', thrown into
// whatever asked for the drawing. So nothing draws while the context is lost.
import type { Map as MLMap } from "maplibre-gl";
import { styleFor } from "./base";
import type { MapFlavor } from "./style";

export function followContextLoss(map: MLMap, flavor: () => MapFlavor, onLost: () => void): { readonly lost: boolean } {
  let lost: MapFlavor | null = null;
  map.on("webglcontextlost", () => {
    lost = flavor();
    onLost();
  });
  // The library puts back the style it had (and fires style.load). A theme changed in between is set now: the caller held it back.
  map.on("webglcontextrestored", () => {
    const before = lost;
    lost = null;
    if (before !== flavor()) map.setStyle(styleFor(flavor()), { diff: false });
  });
  return { get lost() { return lost !== null; } };
}
