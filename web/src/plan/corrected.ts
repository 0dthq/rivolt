import type { TripRoute } from "../lib/api";

// What the served plan's corrected figures mean for how it is worded (see the waypoint fields in api.ts).

const LONGER = { cold: "longer in this cold", heat: "longer in this heat", headwind: "longer into this headwind", rain: "longer in this rain", snow: "longer in this snow", weather: "longer in this weather", setup: "longer with your truck's setup" };

const RAISED = { cold: "cold", heat: "heat", headwind: "headwind", rain: "rain", snow: "snow", weather: "the weather", setup: "your truck's setup" };

// A charge the server raised to cover the next leg, in one line; null when it was not. Over 80% a fast charge slows down a lot.
// limit is the truck's charge limit as last read: the truck stops there, so it has to be set higher first.
export function raisedLine(w: Pick<TripRoute["Waypoints"][number], "DepartureSoC" | "PlannedDepartureSoC" | "ChargeLonger">, limit?: number): string | null {
  const to = Math.round(w.DepartureSoC);
  if (w.PlannedDepartureSoC == null || to <= Math.round(w.PlannedDepartureSoC)) return null;
  const why = RAISED[w.ChargeLonger ?? "weather"] ?? RAISED.weather;
  return `Charge to ${to}% instead of ${Math.round(w.PlannedDepartureSoC)}%: ${why}${to > 80 ? ". The last part, over 80%, takes much longer" : ""}${limit && Math.round(limit) < to ? `. Set the truck's charge limit to ${to}% first` : ""}`;
}

export const longerNote = (cause: keyof typeof LONGER) => LONGER[cause] ?? LONGER.weather;

// The first place the truck reaches late: every time after a longer charge there is the earliest it could be. -1 when none.
export const firstLonger = (route: Pick<TripRoute, "Waypoints">) => route.Waypoints.findIndex((w) => !!w.ChargeLonger);

export const notReached = (route: Pick<TripRoute, "Waypoints">) => route.Waypoints.some((w) => w.NotReached);
