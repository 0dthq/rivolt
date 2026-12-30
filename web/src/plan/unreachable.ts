import type { TripRoute, TripWeatherAdjustment } from "../lib/api";

const BECAUSE = { cold: "In this cold", heat: "In this heat", headwind: "Into this headwind", rain: "In this rain", snow: "In this snow", weather: "In this weather", setup: "With your truck's setup" };

// A place's own name inside a sentence: "Sample Store (Pine Hollow, CO) [Example Charging]" is "Sample Store". What stands in brackets goes before
// the text is cut at its first comma, which could be inside them.
export function placeOnly(name: string | undefined): string {
  return withoutBrackets(name).split(",")[0].trim() || (name ?? "").trim();
}

// A name or address without what stands in brackets; as it is where nothing else would be left.
export function withoutBrackets(name: string | undefined): string {
  const whole = (name ?? "").trim();
  return whole.replace(/\([^()]*\)|\[[^[\]]*\]/g, "").replace(/\s+/g, " ").trim() || whole;
}

// Why a corrected plan does not get there, in one sentence; null when the correction is not what stops it.
// nameOf is what a stop is called (sendTrip's stopName knows the places of the stops the person added).
export function unreachableLine(route: TripRoute | undefined, adj: TripWeatherAdjustment | undefined, destination?: string, nameOf: (w: TripRoute["Waypoints"][number]) => string = (w) => w.Name): string | null {
  const u = adj?.unreachable;
  if (!u || !route) return null;
  const w = route.Waypoints[u.waypoint];
  const last = u.waypoint === route.Waypoints.length - 1;
  const name = placeOnly((last && destination) || (w && nameOf(w))) || (last ? "your destination" : "the next stop");
  const help = u.leave_with ? `Leave with ${Math.round(u.leave_with)}%.` : u.add_stop ? "Add a stop." : "Leave with more charge or add a stop.";
  return `${BECAUSE[u.cause] ?? BECAUSE.weather} you wouldn't reach ${name}. ${help}`;
}
