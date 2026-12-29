// What charge a plan starts with when the person hasn't chosen one. Leaving now: the truck's charge. Leaving later from home, with the
// truck there: the charge limit set in the truck, or as far as home charging gets by the departure. 100% is never assumed.
import type { Charge } from "../lib/api";

export type StartCharge = {
  soc: number;
  // Which button it is; "" when it is neither (home charging only gets part of the way).
  is: "now" | "limit" | "";
  // What was assumed, said under the buttons; "" when the plan leaves now.
  line: string;
};

export function assumedStart(o: {
  live: number | null;
  limit: number | null;
  atHome: boolean; // the truck is at home and the trip starts there
  hoursUntil: number; // 0 or less: leaving now
  homeKw: number | null;
  packKwh: number | null;
}): StartCharge | null {
  if (o.live == null) return null;
  const live = Math.round(o.live);
  if (!(o.hoursUntil > 0)) return { soc: live, is: "now", line: "" };
  const asNow: StartCharge = { soc: live, is: "now", line: `Assumes the ${live}% the truck has now.` };
  // Never below what is in the truck, and no guess where the power at home isn't known.
  if (!o.atHome || o.limit == null || o.limit <= live || !o.homeKw || !o.packKwh) return asNow;
  const reach = Math.floor(o.live + (o.homeKw * o.hoursUntil * 100) / o.packKwh);
  if (reach >= o.limit) return { soc: o.limit, is: "limit", line: `Assumes you charge to ${o.limit}% before you leave.` };
  if (reach <= live) return asNow;
  return { soc: reach, is: "", line: `Assumes you charge to ${reach}% before you leave. Home charging won't get further by then.` };
}

/** The power the truck usually charges at at home: the middle one of its own home charges. Null with none. */
export function usualHomeKw(charges: Charge[], vehicleId?: string): number | null {
  const kw = charges
    .filter((c) => (!vehicleId || c.VehicleID === vehicleId) && (c.PlaceOverride || c.place_auto) === "home" && c.EnergyAddedKWh > 1 && c.AvgPowerKW > 0)
    .map((c) => c.AvgPowerKW)
    .sort((a, b) => a - b);
  return kw.length ? kw[Math.floor(kw.length / 2)] : null;
}
