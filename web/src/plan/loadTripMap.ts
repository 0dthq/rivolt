import { webglAvailable } from "../map/webgl";

// The map's code (several hundred KB) is not part of the page: it is loaded with the first plan.
export const loadTripMap = () => import("../map/TripRouteMap");

// preloadTripMap loads it while a plan is being made, so the route shows sooner after the answer. Call it once the plan request is on its way: the
// request goes first. A failure is left to the real load, which reports it.
export function preloadTripMap() {
  setTimeout(() => {
    if (!webglAvailable()) return;
    void Promise.all([loadTripMap(), import("../map/loader").then((m) => m.loadMapLibre())]).catch(() => undefined);
  }, 0);
}
