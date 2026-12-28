import type { SavedTripActive, TripPlanMultidayDay, TripPlanMultidayRequest, TripPlanMultidayResponse } from "../lib/api";
import { totalsOf } from "./plannerHelpers";
import { haversineM } from "../lib/nowState";
import { shortChargerName } from "./stays";

const NEAR_M = 2000; // as the server's nearEndM: at a stop, and how much closer to the day's end the truck must be than a stop it has passed
const MAX_VIAS = 8; // the server takes 10 places a day: start, end and these
type At = { lat: number; lon: number };
const metres = (a: At, b: At) => haversineM({ latitude: a.lat, longitude: a.lon }, { latitude: b.lat, longitude: b.lon });

// The request that plans the rest of a saved multi-day trip from where the truck is now. `base` is
// the request the trip was planned with (or one rebuilt from the form for an older save).
export function replanRequest(
  base: TripPlanMultidayRequest,
  active: SavedTripActive,
  now: Date = new Date(),
): { req: TripPlanMultidayRequest; fromDay: number; passed: string[]; soc: number | null } | null {
  const overnight = active.phase === "overnight" && !!active.next_day;
  const fromDay = overnight ? active.next_day! : active.current_day;
  if (!fromDay) return null;
  const days = base.days.slice(fromDay - 1).map((d) => ({ ...d }));
  if (days.length === 0) return null;
  // The first day's own departure is in the past; the server starts it from the truck.
  delete days[0].depart_at;
  const passed: string[] = [];
  if (!overnight && days[0].vias?.length) {
    // The server's rule for vias_passed, on this request's own stops: its numbers count the stops of the days as last saved, which are other
    // ones after a re-plan. At the place the day starts from nothing is passed yet, also not a stop that lies the other way.
    const { position } = active;
    const { end } = days[0];
    const start = base.days[fromDay - 2]?.end ?? base.origin;
    const kept = days[0].vias.filter((v) => {
      if (!position || metres(position, start) <= NEAR_M || metres(v, end) - metres(position, end) < NEAR_M) return true;
      passed.push(v.label ?? "a stop");
      return false;
    });
    if (kept.length) days[0].vias = kept;
    else delete days[0].vias;
  }
  // The truck and its charge are read live: never the values the trip was first planned with.
  const { vehicle_id: _vehicle, starting_soc: _soc, ...rest } = base;
  const projected = overnight ? active.projected_soc : undefined;
  const req: TripPlanMultidayRequest = {
    ...rest,
    days,
    start_at: overnight && active.next_depart_at ? active.next_depart_at : now.toISOString(),
    origin_from_vehicle: true,
    ...(projected !== undefined ? { starting_soc: projected } : {}),
  };
  return { req, fromDay, passed, soc: projected ?? active.position?.soc ?? null };
}

// The trip's request after a re-plan from fromDay: that day keeps the stops it was really planned with, so the next re-plan starts from them.
export function requestAfter(base: TripPlanMultidayRequest, fromDay: number, sent: TripPlanMultidayRequest): TripPlanMultidayRequest {
  return { ...base, days: base.days.map((d, i) => (i === fromDay - 1 ? { ...d, vias: sent.days[0]?.vias } : d)) };
}

// When the truck stands at a night's stop whose charger the plan counts on, and that night has a backup the truck can use: the request that
// plans the next day from here, with the backup first and the charge the truck has now. The saved times don't decide it: people arrive early,
// and find out in the morning, after the saved departure. null when there is nothing to offer.
export function backupRequest(
  base: TripPlanMultidayRequest,
  days: TripPlanMultidayDay[],
  active: SavedTripActive,
  now: Date = new Date(),
): { req: TripPlanMultidayRequest; fromDay: number; name: string; short: boolean; hookup: boolean } | null {
  const pos = active.position;
  if (!pos || !active.current_day) return null;
  const today = active.current_day;
  // Two nights at one hotel, both match: it is the evening of the current day when the server says so, or when its arrival is closer than its
  // departure (back early from a day out). Otherwise it is the morning.
  const cur = days.find((d) => d.index === today);
  const evening = active.phase === "overnight" || (!!cur && Date.parse(cur.arrive_at) - now.getTime() < now.getTime() - Date.parse(cur.depart_at));
  const night = (evening ? [today, today - 1] : [today - 1, today])
    .map((n) => days.find((d) => d.index === n))
    .find((d) => d && d.index < days.length && metres(pos, { lat: d.end.latitude, lon: d.end.longitude }) <= NEAR_M);
  const c = night?.overnight_backup?.charger;
  // An older save may have no place for the charger.
  if (!night || !c || typeof c.lat !== "number" || typeof c.lon !== "number" || (c.tesla_only && base.tesla_ok === false)) return null;
  const rest = base.days.slice(night.index).map((d) => ({ ...d }));
  if (rest.length === 0 || (rest[0].vias?.length ?? 0) >= MAX_VIAS) return null;
  delete rest[0].depart_at;
  const name = c.name ? shortChargerName(c.name, c.distance_m) : "the backup fast charger";
  rest[0].vias = [{ lat: c.lat, lon: c.lon, label: c.name || "Backup fast charger" }, ...(rest[0].vias ?? [])];
  const leave = days.find((d) => d.index === night.index + 1)?.depart_at;
  const { vehicle_id: _vehicle, starting_soc: _soc, ...kept } = base;
  return {
    req: { ...kept, days: rest, start_at: leave && new Date(leave) > now ? leave : now.toISOString(), origin_from_vehicle: true },
    fromDay: night.index + 1,
    name,
    hookup: !!night.overnight?.hookup, // a campground or the like, not a hotel
    short: night.overnight_backup?.needs_soc_pct !== undefined && pos.soc < night.overnight_backup.needs_soc_pct,
  };
}

// The saved trip with its days from `fromDay` on replaced by the new plan, numbered as before.
// Earlier days are kept as saved.
export function mergeReplan(
  old: TripPlanMultidayDay[],
  fromDay: number,
  resp: TripPlanMultidayResponse,
): TripPlanMultidayResponse {
  const done = old.filter((d) => d.index < fromDay);
  const fresh = resp.days.map((d, i) => ({ ...d, index: fromDay + i }));
  const days = [...done, ...fresh];
  return {
    days,
    total: totalsOf(days),
    ...(resp.simulated ? { simulated: true } : {}),
    ...(resp.far_future ? { far_future: true } : {}),
    ...(resp.failed_day ? { failed_day: fromDay + resp.failed_day - 1 } : {}),
    ...(resp.error ? { error: resp.error } : {}),
    ...(resp.error_class ? { error_class: resp.error_class } : {}),
    ...(resp.error_reason ? { error_reason: resp.error_reason } : {}),
    ...(resp.from_position ? { from_position: resp.from_position } : {}),
  };
}
