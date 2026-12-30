import { type TripPlan } from "../lib/api";
import { usePreferences } from "../lib/preferences";
import { legWet, tempText, windText } from "./legWeather";
import { stopName } from "./sendTrip";
import { placeOnly } from "./unreachable";

// A charging stop is worth a warning under this arrival charge. Lower than the destination's target on purpose: the planner routinely plans stops
// at around 10%, and a warning on nearly every plan would be ignored.
const STOP_FLOOR_PCT = 5;

// lowestShort is the point to warn about: a stop under STOP_FLOOR_PCT, or the destination under the person's target when the planner had it at or
// above. Either way the correction for weather and setup is what took 2 points or more off the planner's own figure there. The lower of the two
// when both apply; null when neither does. The figures are the ones the stop rows show. A trip saved before the stops were corrected has only the
// destination's figure to go on.
export function lowestShort(plan: TripPlan): { i: number; charge: number; planned: number } | null {
  const adj = plan.weather_adjustment;
  const route = plan.Routes[0];
  const waypoints = route?.Waypoints ?? [];
  if (!adj) return null;
  const end = waypoints.length - 1;
  // Whole percents, as shown.
  const short = (i: number, charge: number, planned: number) =>
    planned - charge >= 2 && (i === end ? planned >= adj.target_arrival_soc && Math.round(charge) < adj.target_arrival_soc : Math.round(charge) < STOP_FLOOR_PCT);
  if (!waypoints.some((w) => w.PlannedArrivalSoC != null)) {
    const planned = route?.ArrivalSoC ?? 0;
    return short(end, adj.final_arrival_soc, planned) ? { i: end, charge: adj.final_arrival_soc, planned } : null;
  }
  let low: { i: number; charge: number; planned: number } | null = null;
  for (const [i, w] of waypoints.entries()) {
    const planned = w.PlannedArrivalSoC;
    // The destination is last, and takes the place of a stop it is as low as.
    if (planned != null && short(i, w.ArrivalSoC, planned) && (!low || w.ArrivalSoC < low.charge || (i === end && w.ArrivalSoC === low.charge))) {
      low = { i, charge: w.ArrivalSoC, planned };
    }
  }
  return low;
}

// The name of the point lowestShort found, as the warning and the phone sheet's peek line say it.
export function lowPointPlace(plan: TripPlan, i: number, destLabel?: string): string {
  const waypoints = plan.Routes[0].Waypoints;
  const name = stopName(plan.Routes[0], waypoints[i]);
  return i === waypoints.length - 1 ? placeOnly(destLabel) || name || "your destination" : name || "your stop";
}

// WeatherAdjustmentChip is the one warning for a low point the correction for
// weather (and the truck's setup) makes. It names only what the correction
// counts: not the temperature and the wind where the planner's own figures
// hold them (planner_weather).
//
// Temperature and wind read in the account's units (Settings); the thresholds stay metric, as the server's numbers are.
export function WeatherAdjustmentChip({ plan, destLabel }: { plan: TripPlan; destLabel?: string }) {
  const { temperatureUnit, distanceUnit } = usePreferences();
  const adj = plan.weather_adjustment;
  if (!adj) return null;
  // A plan the correction stops is said by the route itself (RouteCard), where a phone shows it.
  if (adj.unreachable) return null;
  const low = lowestShort(plan);
  if (!low) return null;
  const waypoints = plan.Routes[0].Waypoints;
  const end = low.i === waypoints.length - 1;
  const place = lowPointPlace(plan, low.i, destLabel);
  // Only what was driven since the last charge made this point low.
  let from = low.i - 1;
  // A charge leaves more than half a point over the arrival, as the server judges it; less is rounding at a stop driven through.
  while (from > 0 && !(waypoints[from].DepartureSoC > waypoints[from].ArrivalSoC + 0.5)) from--;
  const driven = adj.legs.slice(from, low.i);
  const help =
    from === 0 && adj.leave_with
      ? `Leave with ${Math.round(adj.leave_with)}%.`
      : waypoints[from].DepartureSoC > 99
        ? "Even a full charge doesn't change that. Add a stop."
        : `Leave with more charge or ${end ? "add a stop" : "stop earlier"}.`;
  const reasons = (() => {
    // Pick the worst leg and describe its dominant weather factor(s).
    // Profile reasons (wheels/tires/accessories/payload) are
    // trip-wide so they slot in alongside per-leg weather.
    let worst = driven[0];
    driven.forEach((leg) => {
      if (leg.multiplier > worst.multiplier) worst = leg;
    });
    const out: string[] = [];
    // temp_c is the feels-like temperature and the threshold stays on it; the stop row prints the air temperature (air_temp_c),
    // so say "feels like" when the two differ after rounding.
    const feels = worst.temp_c != null ? tempText(worst.temp_c, temperatureUnit) : "";
    const air = worst.air_temp_c != null ? tempText(worst.air_temp_c, temperatureUnit) : feels;
    const temp = feels === air ? feels : `feels like ${feels}`;
    const own = !adj.planner_weather;
    if (own && worst.temp_c != null && worst.temp_c < 10) out.push(`cold (${temp})`);
    if (own && worst.temp_c != null && worst.temp_c > 30) out.push(`heat (${temp})`);
    if (own && worst.headwind_kph != null && worst.headwind_kph > 10) out.push(`${windText(worst.headwind_kph, distanceUnit)} headwind`);
    const wet = legWet(worst);
    if (wet) out.push(wet);
    if (adj.profile_reasons) out.push(...adj.profile_reasons);
    return out;
  })();
  const title = `You'd reach ${place} with only ${low.charge.toFixed(0)}%`;
  return (
    <div data-low-point className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-3 text-sm">
      <div className="font-medium text-amber-200">{title}</div>
      <div className="mt-1 text-amber-300/80">
        Rivian's planner shows <span className="font-semibold text-amber-100">{low.planned.toFixed(0)}%</span> there
        {end ? ` and your target is ${adj.target_arrival_soc.toFixed(0)}%` : ""}. This counts {reasons.length > 0 ? reasons.join(" + ") : "conditions along the route"}.{" "}
        {help}
      </div>
    </div>
  );
}
