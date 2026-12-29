import type { TripRoute } from "../lib/api";

// What the served plan's corrected figures mean for how it is worded (see the waypoint fields in api.ts).

const LONGER = { cold: "longer in this cold", heat: "longer in this heat", headwind: "longer into this headwind", rain: "longer in this rain", snow: "longer in this snow", weather: "longer in this weather", setup: "longer with your truck's setup" };

export const longerNote = (cause: keyof typeof LONGER) => LONGER[cause] ?? LONGER.weather;

// The first place the truck reaches late: every time after a longer charge there is the earliest it could be. -1 when none.
export const firstLonger = (route: Pick<TripRoute, "Waypoints">) => route.Waypoints.findIndex((w) => !!w.ChargeLonger);

export const notReached = (route: Pick<TripRoute, "Waypoints">) => route.Waypoints.some((w) => w.NotReached);
