import { type TripPlan } from "../lib/api";
import { usePreferences } from "../lib/preferences";
import { tempText, windText } from "./legWeather";

// lowestShort is the lowest point of the plan, a stop or the destination, where the corrected charge is under the arrival target because of the
// correction (2 points or more below the planner's own figure there). Null when there is none. The target is the one the destination is judged by.
export function lowestShort(plan: TripPlan): { i: number; charge: number; planned: number } | null {
  const adj = plan.weather_adjustment;
  const waypoints = plan.Routes[0]?.Waypoints ?? [];
  let low: { i: number; charge: number; planned: number } | null = null;
  adj?.adjusted_arrival_soc.forEach((charge, leg) => {
    const w = waypoints[leg + 1];
    if (!w) return;
    const planned = w.PlannedArrivalSoC ?? w.ArrivalSoC;
    if (charge < adj.target_arrival_soc && planned - charge >= 2 && (!low || charge < low.charge)) low = { i: leg + 1, charge, planned };
  });
  return low;
}

// WeatherAdjustmentChip is the one warning for a low point the correction for
// weather (and the truck's setup) makes. Rivian's planner doesn't see
// temperature / wind / precip, so cold days and headwind days silently turn
// comfortable plans into stranded ones.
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
  const w = waypoints[low.i];
  const place = end ? destLabel?.split(",")[0] || w.Name || "your destination" : w.Name || "your stop";
  const reasons = (() => {
    // Pick the worst leg and describe its dominant weather factor(s).
    // Profile reasons (wheels/tires/accessories/payload) are
    // trip-wide so they slot in alongside per-leg weather.
    const driven = adj.legs.slice(0, low.i);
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
    if (worst.temp_c != null && worst.temp_c < 10) out.push(`cold (${temp})`);
    if (worst.temp_c != null && worst.temp_c > 30) out.push(`heat (${temp})`);
    if (worst.headwind_kph != null && worst.headwind_kph > 10) out.push(`${windText(worst.headwind_kph, distanceUnit)} headwind`);
    if (worst.precip_mm != null && worst.precip_mm > 0.5) out.push("rain");
    if (adj.profile_reasons) out.push(...adj.profile_reasons);
    return out;
  })();
  const title = `You'd reach ${place} with only ${low.charge.toFixed(0)}%`;
  return (
    <div data-low-point className="rounded-lg border border-amber-700/50 bg-amber-950/30 p-3 text-sm">
      <div className="font-medium text-amber-200">{title}</div>
      <div className="mt-1 text-amber-300/80">
        Rivian's planner shows <span className="font-semibold text-amber-100">{low.planned.toFixed(0)}%</span> there and your target is{" "}
        {adj.target_arrival_soc.toFixed(0)}%. This counts {reasons.length > 0 ? reasons.join(" + ") : "conditions along the route"}.{" "}
        {end ? "Leave with more charge or add a stop." : "Leave with more charge or stop earlier."}
      </div>
    </div>
  );
}
