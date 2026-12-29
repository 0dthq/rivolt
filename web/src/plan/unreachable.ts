import type { TripRoute, TripWeatherAdjustment } from "../lib/api";

const BECAUSE = { cold: "In this cold", heat: "In this heat", headwind: "Into this headwind", rain: "In this rain", snow: "In this snow", weather: "In this weather", setup: "With your truck's setup" };

// Why a corrected plan does not get there, in one sentence; null when the correction is not what stops it.
export function unreachableLine(route: TripRoute | undefined, adj: TripWeatherAdjustment | undefined, destination?: string): string | null {
  const u = adj?.unreachable;
  if (!u || !route) return null;
  const w = route.Waypoints[u.waypoint];
  const last = u.waypoint === route.Waypoints.length - 1;
  const name = ((last ? destination || w?.Name : w?.Name) || "").split(",")[0].trim() || (last ? "your destination" : "the next stop");
  const help = u.leave_with ? `Leave with ${Math.round(u.leave_with)}%.` : u.add_stop ? "Add a stop." : "Leave with more charge or add a stop.";
  return `${BECAUSE[u.cause] ?? BECAUSE.weather} you wouldn't reach ${name}. ${help}`;
}
