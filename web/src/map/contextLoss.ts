// A browser drops a background page's WebGL context (phones do). MapLibre then has no style until the context is back, and addSource on such a map
// makes an empty one, whose style.load draws our sources before the call that made it adds them again: 'Source ... already exists', thrown into
// whatever asked for the drawing. So nothing draws while the context is lost, and when it is back the style is loaded afresh: each map's style.load
// draws what it holds now, not what was on it when the context went (a layer turned off meanwhile stays off, an answer that arrived is there).
import type { Map as MLMap } from "maplibre-gl";
import { styleFor } from "./base";
import type { MapFlavor } from "./style";

export function followContextLoss(map: MLMap, flavor: () => MapFlavor, onLost: () => void): { readonly lost: boolean } {
  let lost = false;
  map.on("webglcontextlost", () => {
    lost = true;
    onLost();
  });
  // The library starts putting back the style it had; this one replaces it before it loads.
  map.on("webglcontextrestored", () => {
    lost = false;
    map.setStyle(styleFor(flavor()), { diff: false });
  });
  return { get lost() { return lost; } };
}
