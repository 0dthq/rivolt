import { hookupById, hookupNote, stayLine, type HookupId } from "./hookups";
import { unreachableLine } from "./unreachable";
import { stopName } from "./sendTrip";
import { WeatherAdjustmentChip } from "./WeatherAdjustmentChip";
import { firstLonger, notReached } from "./corrected";
import { fmtRange, tripSpend } from "../lib/planCost";
import { arrivalMs, formatDuration } from "./format";
import { RidbCredit } from "./StayCard";
import { CAMP_WARNING, campPowerLine, outletLabel, overnightBackupLine } from "./stays";
import { Suspense } from "react";
import { type FromPosition, type TripPlan, type TripPlanMultidayDay, type TripPlanMultidayResponse } from "../lib/api";
import { Card } from "../components/ui";
import { ProNote, ProTag } from "../components/ProTag";
import { RouteCard } from "./RouteCard";
import { chargingStopCount } from "./waypoints";
import { OvernightSuggestions } from "./OvernightSuggestions";
import type { OvernightAdder } from "./tripTypes";
import { Stat } from "./Stat";
import { formatDistance, usePreferences } from "../lib/preferences";
import { wholeDistance } from "./units";
import { FarFutureNote } from "./FarFutureNote";
import { replanFromWords } from "./plannerHelpers";
import { backupStart } from "./replan";
import { knownZone, sameClock, tripClocks, type TripZones } from "./zones";
import { Icon, sleepIcon } from "../icons";

// LONG_DAY_THRESHOLD_MI / LONG_DAY_THRESHOLD_HR drive the "long day"
// chip on each day card. Picked from the road-trip rule of thumb that
// driving more than ~10 hours or ~600 miles in a single day is fatigue
// territory.
export const LONG_DAY_THRESHOLD_MI = 600;
export const LONG_DAY_THRESHOLD_HR = 9;

const SIMULATED_NOTE =
  "This plan was built from preview data, not from Rivian's planner. Distances and times are realistic; stops and charge times are estimates for testing.";

export type StayChoice = { hookup?: HookupId; kw: number; campground?: boolean };

const fmtDate = (iso: string, zone?: string) =>
  new Date(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: knownZone(zone) });
// A day has one arrival figure, the corrected one where there is one (plans saved before the server sent the same number in both).
const arrivalSoc = (day: TripPlanMultidayDay) => day.weather_adjustment?.final_arrival_soc ?? day.arrival_soc;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
// A day leaves on the clock of the place it starts at and arrives on the clock where it ends. A plan saved before start_tz has the night before's
// end instead, and the viewer's own clock on day 1.
const dayZones = (day: TripPlanMultidayDay, before?: TripPlanMultidayDay): TripZones => ({ depart: day.start_tz ?? before?.end_tz, arrive: day.end_tz });
// How a day's arrival reads: corrected figures make it the earliest it could be, or not at all.
function arriveWords(day: TripPlanMultidayDay, before?: TripPlanMultidayDay) {
  const r = day.plan.Routes?.[0];
  if (r && notReached(r)) return "Arrival not reached";
  const later = !!r && firstLonger(r) >= 0;
  return `Arrive ${later ? "" : "about "}${dayTimes(day, before).arrive}${later ? " or later" : ""} at ${arrivalSoc(day).toFixed(0)}%`;
}

function dayTimes(day: TripPlanMultidayDay, before?: TripPlanMultidayDay): { depart: string; arrive: string } {
  const at = (iso?: string) => (iso ? Math.round(new Date(iso).getTime() / 60_000) * 60_000 : NaN);
  // The arrival is the one the day's card works out from its route, so the header, the night and the list agree. A plan kept from an earlier
  // request has the planner's times from then; the card moves them to this day's departure.
  const r = day.plan.Routes?.[0];
  const origin = r?.Waypoints[0];
  const dest = r?.Waypoints[r.Waypoints.length - 1];
  const shift = day.depart_at && origin?.DepartureTimeUTC ? new Date(day.depart_at).getTime() - new Date(origin.DepartureTimeUTC).getTime() : 0;
  const arriveMs = (r && dest?.ArrivalTimeUTC ? arrivalMs(r, origin, dest, shift, true) : null) ?? at(day.arrive_at);
  const clocks = tripClocks(dayZones(day, before), arriveMs);
  const write = (ms: number, clock: typeof clocks.depart) => (Number.isFinite(ms) ? clock(ms, "numeric") : "");
  return { depart: write(at(day.depart_at), clocks.depart), arrive: write(arriveMs, clocks.arrive) };
}

// OvernightRow is the night between two days: where, when you get in, and what
// the charger adds. The next day's card starts from it. failedFor is the backup that day starts from when the charger here failed.
// `before` is the day before `day`, whose end says the clock `day` left on.
export function OvernightRow({ day, before, stay, needsAdapter, failedFor }: { day: TripPlanMultidayDay; before?: TripPlanMultidayDay; stay?: StayChoice; needsAdapter: boolean; failedFor?: string }) {
  const { distanceUnit } = usePreferences();
  const o = day.overnight;
  if (!o) return null;
  const hk = stay && stay.hookup !== "none" ? hookupById(stay.hookup) : undefined;
  const kw = o.planned_kw ?? o.l2_kw;
  const camp = !!stay?.campground && !!hk;
  return (
    <div data-overnight-row className="flex gap-3 rounded-lg border border-dashed border-neutral-700 px-3 py-2.5 text-sm">
      <Icon svg={sleepIcon} className="mt-0.5 text-base leading-none" />
      <div className="min-w-0 space-y-0.5">
        <div data-stay-line className="font-medium text-neutral-100">
          {hk && !camp ? stayLine(o.name || "your stop", hk.id, kw) : `Overnight at ${o.name || "your stop"}`}<ProTag className="ml-2" />
        </div>
        {camp && hk && <div data-stay-line-camp className="text-sm text-neutral-200">{`Campground overnight, ${outletLabel(hk.id)}, about ${kw} kW (estimate)`}</div>}
        {hk && <div data-stay-note className="text-xs text-neutral-500">{camp ? campPowerLine(hk.id, kw) : hookupNote(hk.id, kw)}</div>}
        {camp && <div data-stay-warning className="text-xs text-amber-400">{CAMP_WARNING}</div>}
        <div className="text-neutral-400">
          {arriveWords(day, before)}. Parked about {o.parked_hours.toFixed(0)} h.
        </div>
        <div className="text-neutral-400">
          {failedFor ? (
            <span data-overnight-failed className="text-amber-400">You said the charger here did not work. Day {day.index + 1} starts at {failedFor}.</span>
          ) : kw > 0 ? (
            <>
              Charging at {kw} kW adds about {o.added_kwh.toFixed(0)} kWh → leave at{" "}
              <span className="font-mono text-emerald-400">{o.post_charge_soc_pct.toFixed(0)}%</span>
              {o.capped ? " (capped)" : ""}
            </>
          ) : (
            <>No charger overnight.{day.destination_reached !== false && ` Leave at ${arrivalSoc(day).toFixed(0)}%.`}</>
          )}
        </div>
        {day.overnight_backup && kw > 0 && !failedFor && (
          <div data-overnight-backup className="text-xs text-amber-400">{overnightBackupLine(day.overnight_backup, (km) => formatDistance(km, distanceUnit), needsAdapter)}</div>
        )}
      </div>
    </div>
  );
}

// MultidayResult renders a multi-day trip as a stack of day cards (each with its
// own map and itinerary) with the overnight between them, under a trip-total
// header. Every day is on the page: the map-first sheet belongs to one route, so
// days are stacked in the page flow instead.
export function MultidayResult({
  response,
  originLabel,
  destLabel,
  departureAt,
  onAddOvernight,
  stays,
  needsAdapter = true,
  hasAdapter,
  replan,
  dayAction,
}: {
  response: TripPlanMultidayResponse;
  originLabel: string;
  destLabel: string;
  departureAt?: string;
  onAddOvernight?: OvernightAdder;
  // What each night's stop has (by the stop's name), from the planner: the hookup the user chose.
  stays?: Record<string, StayChoice>;
  // Whether the truck needs an adapter at a Tesla connector (vehicleNeedsTeslaAdapter).
  needsAdapter?: boolean;
  hasAdapter?: boolean;
  // Set when the days from `fromDay` on were planned from the truck's position, or from the place `from` says.
  replan?: { fromDay: number; position?: FromPosition; mid: boolean; from?: string };
  // Drawn at the end of each day that has a route, with the names of its two ends.
  dayAction?: (day: TripPlanMultidayDay) => React.ReactNode;
}) {
  const { distanceUnit } = usePreferences();
  const chargeMin = Math.round(response.total.charging_duration_sec / 60);
  // A longer charge on any day makes the trip's charging time the least it could be.
  const chargingLonger = response.days.some((d) => !!d.plan.Routes?.[0] && firstLonger(d.plan.Routes[0]) >= 0);
  const spend = tripSpend(response.days.map((d) => d.costs?.[0]));
  // A saved day can have charging stops and no costs: they are left out of the sum too.
  const uncosted = response.days.some((d) => !d.costs?.[0] && !!d.plan.Routes?.[0] && chargingStopCount(d.plan.Routes[0]) > 0);
  const money = (v: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: spend?.currency ?? "USD" }).format(v);
  const spendText = spend ? `${fmtRange(spend.low, spend.high, money)}${spend.unpriced || uncosted || chargingLonger ? " or more" : ""}` : "";
  const failed = response.failed_day;
  // Whether the trip has more than one clock anywhere: then each day's list names the zone it starts in.
  const manyClocks = response.days.some((d) => {
    const at = Date.parse(d.depart_at ?? "");
    const first = response.days[0]?.start_tz;
    return !!first && Number.isFinite(at) && [d.start_tz, d.end_tz, ...(d.plan.Routes?.[0]?.Waypoints.map((w) => w.Zone) ?? [])].some((z) => !!z && !sameClock(at, first, z));
  });
  // A trip with a day the truck does not get through has no totals, and the server leaves out what follows that day.
  const stopped = response.days.find((d) => d.plan.Routes?.[0] && notReached(d.plan.Routes[0]));
  const short = !!stopped;
  const cut = !!stopped && (failed ?? 0) > stopped.index;
  // A trip that ends where it began is a round trip, not "Los Angeles → Los Angeles".
  const title = short
    ? `Trip: ${originLabel || "Origin"} → ${destLabel || "Destination"}`
    : originLabel && originLabel === destLabel
      ? `${response.days.length}-day round trip from ${originLabel}`
      : `${response.days.length}-day trip: ${originLabel || "Origin"} → ${destLabel || "Destination"}`;
  const cause = response.error_reason || response.error || "Rivian's planner didn't return a route";
  return (
    <Card title={title}>
      <ProNote className="mb-3">Multi-day plans with overnights are part of Pro</ProNote>
      <dl className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Days" value={short ? "—" : String(response.days.length)} />
        <Stat label="Total distance" value={short ? "—" : wholeDistance(response.total.distance_meters, distanceUnit)} />
        <Stat label="Drive time" value={short ? "—" : formatDuration(response.total.drive_duration_sec)} />
        <Stat label="Charging" value={short ? "—" : `${chargeMin} min${chargingLonger ? " or more" : ""}`} />
        {spend && <Stat label="Charging cost (estimate)" value={short ? "—" : spendText} />}
      </dl>
      {replan && (
        <p data-replan-note className="mb-3 rounded-md border border-emerald-900/50 bg-emerald-950/20 px-3 py-2 text-sm text-neutral-200">
          Re-planned from day {replan.fromDay}: {replan.from ?? (replan.position ? replanFromWords(replan.position) : "")}. Your saved plan is unchanged until you update it.
        </p>
      )}
      {response.far_future && (
        <div className="mb-3">
          <FarFutureNote show />
        </div>
      )}
      {response.simulated && (
        <div className="mb-3">
          <span
            title={SIMULATED_NOTE}
            className="inline-block rounded-sm bg-amber-900/40 px-1.5 py-0.5 text-xs text-amber-300"
          >
            Simulated
          </span>
          <p className="mt-1 text-xs text-neutral-400">Simulated plan. {SIMULATED_NOTE}</p>
        </div>
      )}
      {cut && (
        <p role="alert" data-days-left-out className="mb-3 rounded-md border border-amber-700/50 bg-amber-950/30 p-3 text-sm text-amber-200">
          Day {stopped.index} doesn&apos;t get there, so the days after it are left out.
        </p>
      )}
      {failed && !short ? (
        <div role="alert" className="mb-3 rounded-md border border-amber-700/50 bg-amber-950/30 p-3 text-sm text-amber-200">
          <div className="font-semibold">
            {failed > 1 ? `Planned through day ${failed - 1}.` : `Day ${failed} couldn't be planned.`}
          </div>
          <div className="mt-0.5 text-amber-200/80">
            {failed > 1 ? `Day ${failed} failed: ${cause}. Fix day ${failed} and plan again; earlier days are kept.` : `${cause}. Check the stops and plan again.`}
          </div>
        </div>
      ) : null}
      <div className="space-y-3">
        {response.days.map((d, i) => {
          const r = d.plan.Routes?.[0];
          // Per-day origin label = previous day's overnight name, or
          // the trip origin on Day 1. Destination label = this day's
          // overnight name, or the trip destination on the last day.
          const from = backupStart(response.days[i - 1], d);
          const dayOrigin = from
            ? capital(from.name)
            : replan?.mid && d.index === replan.fromDay
            ? "Your truck"
            : i === 0
            ? (originLabel || "Origin")
            : (response.days[i - 1].overnight?.name || `Overnight ${i}`);
          // The day a cut trip ends on has no night: it still ends where the night would have been.
          const dayDest = d.overnight?.name
            ?? (cut && stopped.index === d.index ? d.end?.label || `Overnight ${i + 1}` : undefined)
            ?? (i === response.days.length - 1 ? (destLabel || "Destination") : `Overnight ${i + 1}`);
          const miles = r ? r.TotalDriveDistanceMeters / 1609.344 : 0; // the long-day rule is in miles whatever the display unit
          const hrs = r ? r.TotalDriveDurationSec / 3600 : 0;
          const isLongDay = miles > LONG_DAY_THRESHOLD_MI || hrs > LONG_DAY_THRESHOLD_HR;
          const stops = r ? chargingStopCount(r) : 0;
          const times = dayTimes(d, response.days[i - 1]);
          const shortM = r && r.BatteryEmptyToDestMeters > 0 ? r.BatteryEmptyToDestMeters : 0;
          return (
            <div key={d.index} className="space-y-3">
              <div data-day-card className="rounded-lg border border-neutral-800 bg-neutral-950/40 p-3">
                <div className="mb-3">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="rounded-sm bg-emerald-900/40 px-1.5 py-0.5 text-xs font-semibold text-emerald-200">
                      Day {d.index}
                    </span>
                    {d.depart_at && <span className="text-sm font-medium text-neutral-100">{fmtDate(d.depart_at, dayZones(d, response.days[i - 1]).depart)}</span>}
                    {isLongDay && (
                      <span
                        className="rounded-sm bg-amber-900/40 px-1.5 py-0.5 text-xs text-amber-300"
                        title={`Over ${wholeDistance(LONG_DAY_THRESHOLD_MI * 1609.344, distanceUnit)} or ${LONG_DAY_THRESHOLD_HR} h of driving. Consider an earlier overnight.`}
                      >
                        long day
                      </span>
                    )}
                  </div>
                  <div className="mt-1 text-sm text-neutral-300">
                    {dayOrigin} → {dayDest}
                  </div>
                  <div className="mt-0.5 text-xs text-neutral-400">
                    {d.depart_at ? `Depart ${times.depart} at ${d.departure_soc.toFixed(0)}%` : `Start at ${d.departure_soc.toFixed(0)}%`}
                    {r && ` · ${wholeDistance(r.TotalDriveDistanceMeters, distanceUnit)}${notReached(r) ? "" : ` · ${formatDuration(r.TotalDriveDurationSec)} driving`} · ${stops} charging stop${stops === 1 ? "" : "s"}`}
                    {d.arrive_at && ` · ${arriveWords(d, response.days[i - 1]).replace(/^A/, "a")}`}
                  </div>
                </div>
                {from && (
                  <p data-from-backup className="mb-2 text-xs text-amber-400">
                    Drive to {from.name} and charge to {d.departure_soc.toFixed(0)}% first. This day doesn&apos;t count that drive or charge.
                  </p>
                )}
                {d.soc_below_limit && !shortM && (
                  <p className="mb-2 text-xs text-rose-300">The battery gets very low on this day.</p>
                )}
                {d.destination_reached === false && (
                  <div role="alert" className="mb-3 rounded-md border border-rose-900 bg-rose-950/40 p-2.5 text-sm text-rose-200">
                    {unreachableLine(r, d.weather_adjustment, dayDest, (w) => stopName(r, w)) ? (
                      <div data-weather-unreachable className="font-semibold">Day {d.index}: {unreachableLine(r, d.weather_adjustment, dayDest, (w) => stopName(r, w))}</div>
                    ) : (
                      <>
                        <div className="font-semibold">Day {d.index} can't reach {dayDest} on available chargers.</div>
                        <div className="mt-0.5 text-rose-300/80">
                          {shortM ? `The battery would run out about ${wholeDistance(shortM, distanceUnit)} before ${dayDest}. ` : ""}
                          Add an overnight or a via near a fast charger.
                        </div>
                      </>
                    )}
                  </div>
                )}
                {r && stops === 0 && !notReached(r) && (
                  <p className="mb-2 text-xs text-neutral-400">
                    No charging stop needed on this day; you arrive with about {arrivalSoc(d).toFixed(0)}%.
                  </p>
                )}
                {r && (
                  <div className="mb-2 empty:hidden">
                    <WeatherAdjustmentChip plan={{ Routes: [r], weather_adjustment: d.weather_adjustment } as TripPlan} destLabel={dayDest} />
                  </div>
                )}
                {r ? (
                  <Suspense
                    fallback={
                      <div data-suspense className="h-80 animate-pulse rounded-lg border border-neutral-800 bg-neutral-900/50" />
                    }
                  >
                    <RouteCard
                      stacked
                      route={r}
                      index={0}
                      allRoutes={d.plan.Routes ?? [r]}
                      originLabel={dayOrigin}
                      destLabel={dayDest}
                      dayLabel={`Day ${d.index}`}
                      adjustment={d.weather_adjustment}
                      // Only the first day, from home, "leaves charged": a day that starts at an overnight, or at the truck's position, shows the
                      // chargers near its start.
                      startsAtOrigin={i === 0 && !(replan?.mid && d.index === replan.fromDay)}
                      departureAt={d.depart_at || departureAt}
                      zones={dayZones(d, response.days[i - 1])}
                      manyClocks={manyClocks}
                      cost={d.costs?.[0]}
                      primaryCost={d.costs?.[0]}
                    />
                  </Suspense>
                ) : (
                  <div className="text-xs text-rose-300">
                    Rivian returned no route for this day.
                  </div>
                )}
                {r && dayAction?.(d)}
              </div>
              {r && !d.overnight && !notReached(r) && <OvernightSuggestions route={r} day={d.index} onUse={onAddOvernight} needsAdapter={needsAdapter} hasAdapter={hasAdapter} />}
              <OvernightRow day={d} before={response.days[i - 1]} stay={d.overnight?.name ? stays?.[d.overnight.name] : undefined} needsAdapter={needsAdapter} failedFor={response.days[i + 1] ? backupStart(d, response.days[i + 1])?.name : undefined} />
            </div>
          );
        })}
      </div>
      {Object.values(stays ?? {}).some((s) => s.campground) && <RidbCredit className="mt-3 text-xs text-neutral-500" />}
    </Card>
  );
}
