import { ChargeRing } from "./RingMark";
import "../styles/next-plan.css";
import { useEffect, useRef, type CSSProperties } from "react";
import { chargerKindOfKw, chargerLabel } from "../lib/chargerLabels";
import type { TripCostStop, TripRoute } from "../lib/api";
import { formatDuration, formatWaypointTime } from "./format";
import type { Clock } from "./zones";
import type { StopTime } from "./stopTimes";
import { revealStop } from "./reveal";
import { Unit } from "./Unit";
import { StopPriceNote } from "./StopPrice";
import { stopCostText } from "../lib/planCost";
import { usePreferences } from "../lib/preferences";
import { distanceIn } from "./units";
import { legWeatherTags, type LegWeatherFacts } from "./legWeather";
import { underReserve, useReservePct } from "./reserve";
import { longerNote, raisedLine } from "./corrected";

// StopCard: one itinerary entry for the planner (start, charging
// stop, arrival). A charging stop expands when selected (from here or from the
// map) to show the charger, network, SoC in and out, charge time, energy, power
// and cost. The parent renders these inside <ol data-plan-timeline>.
type Waypoint = TripRoute["Waypoints"][number];

// "11:10 PM → 11:35 PM" at a stop: the words are for a screen reader, which would otherwise hear two times and an arrow.
function Stay({ arrive, leave }: { arrive: string; leave: string }) {
  if (!arrive && !leave) return null;
  return (
    <span data-stay-times className="min-[200px]:whitespace-nowrap">
      {arrive && <><span className="sr-only">arrive </span>{arrive}</>}
      {arrive && leave && <span aria-hidden="true"> → </span>}
      {leave && <><span className="sr-only">{arrive ? ", leave " : "leave "}</span>{leave}</>}
    </span>
  );
}

export function StopCard({
  kind,
  name,
  waypoint: w,
  chargeLimit,
  prev,
  stopCost,
  currency,
  timeShiftMs,
  clock,
  selected,
  onSelect,
  showLeg,
  weather,
  weatherNote,
  ring = false,
  hovered = false,
  onHover,
  correctedArrival,
  nodeColor,
  later,
  time,
}: {
  kind: "start" | "stop" | "via" | "end";
  name: string;
  waypoint: Waypoint;
  // The truck's charge limit as last read, where a raised charge goes over it.
  chargeLimit?: number;
  prev?: Waypoint;
  stopCost?: TripCostStop;
  currency: string;
  timeShiftMs: number;
  // The clock this row's times are on (tripClocks); the viewer's own when left out.
  clock?: Clock;
  selected: boolean;
  onSelect: () => void;
  showLeg: boolean;
  // The weather on the leg that arrives here: tags in the row, and (for a charging stop) the estimate and climb lines in its detail.
  weather?: LegWeatherFacts | null;
  weatherNote?: string[];
  // plan_v2: this charging stop is drawn as the charge ring (the map's marker too), in place of the rail's dot.
  ring?: boolean;
  // plan_v2: the pointer is over this stop's marker on the map (or over this row): both are highlighted.
  hovered?: boolean;
  onHover?: (on: boolean) => void;
  // plan_v2: the weather-corrected arrival charge the hero shows; the end row then says that figure (tinted against the target) with Rivian's own beside it.
  correctedArrival?: number;
  // A charge before this place takes longer than planned: its times are the earliest they could be.
  later?: boolean;
  // plan_v2: the colour of this row's dot, for a trip's start and end (the map's pin colours).
  nodeColor?: string;
  // The row's times, drive and clock change (stopTimes.ts); without it the times are written on `clock`.
  time?: StopTime;
}) {
  const { distanceUnit } = usePreferences();
  const reserve = useReservePct();
  const money = (v: number) => new Intl.NumberFormat(undefined, { style: "currency", currency: currency || "USD" }).format(v);
  const orLater = (t: string) => (t && later ? `${t} or later` : t);
  const arr = orLater(time ? time.arrive : formatWaypointTime(w.ArrivalTimeUTC, timeShiftMs, true, clock));
  const plainArr = time ? time.arrive : formatWaypointTime(w.ArrivalTimeUTC, timeShiftMs, true, clock);
  const plainDep = time ? time.leave : formatWaypointTime(w.DepartureTimeUTC, timeShiftMs, true, clock);
  // A longer charge puts off its own departure too.
  const dep = plainDep && w.ChargeLonger ? `${plainDep} or later` : orLater(plainDep);
  // "1:00 PM → 1:25 PM or later" says it once, for both.
  const stayArr = plainDep ? plainArr : arr;
  // The truck does not get here on the corrected charge: no figures, times or price.
  const unreached = !!w.NotReached;
  // From the row above, as the drive time is: a place the list leaves out is inside both.
  const leg = !showLeg || !prev ? 0 : time ? time.driveM : (w.DistanceFromOriginMeters ?? 0) - (prev.DistanceFromOriginMeters ?? 0);
  const adapter = w.AdapterRequired && /\bTesla\b|\[Tesla\]/i.test(w.Name);
  // No known price: the row says nothing, the detail and the trip's total say where it stands.
  const costText = stopCostText(stopCost, money);
  const inSoc = Math.max(0, Math.min(100, w.ArrivalSoC));
  const outSoc = Math.max(0, Math.min(100, w.DepartureSoC));
  const isStop = kind === "stop";
  // The stop's own station rating says what kind of charger it is (Fast from 50 kW, else Medium); no rating, no word.
  const stopType = chargerKindOfKw(w.MaxPowerKW);
  const raised = isStop ? raisedLine(w, chargeLimit) : null;
  const detail = isStop && selected;
  const weatherTags = kind === "start" ? [] : legWeatherTags(weather ?? null);
  const cardRef = useRef<HTMLLIElement>(null);
  const titleRef = useRef<HTMLButtonElement>(null);
  // When the detail opens (a tap here, or a tap on the stop's map marker),
  // bring the whole card, title included, into view.
  useEffect(() => {
    if (detail && cardRef.current && titleRef.current) revealStop(cardRef.current, titleRef.current);
  }, [detail]);
  return (
    <>
    {time?.date && <li data-list-note data-new-day className="pt-sub px-3 py-1 text-neutral-400">{time.date}</li>}
    {time?.change && <li data-list-note data-zone-change className="pt-sub px-3 py-1 text-neutral-400">{time.change}</li>}
    <li ref={cardRef} data-kind={kind} style={nodeColor ? ({ "--node": nodeColor } as CSSProperties) : undefined} data-selected={selected ? "true" : undefined} data-ring={ring ? "" : undefined} onPointerEnter={ring ? (e) => { if (e.pointerType === "mouse") onHover?.(true); } : undefined} onPointerLeave={ring ? (e) => { if (e.pointerType === "mouse") onHover?.(false); } : undefined}>
      {ring && (
        <span data-charge-ring-rail aria-hidden="true">
          <ChargeRing size={28} arrival={w.ArrivalSoC} departure={w.DepartureSoC} on={selected || hovered} />
        </span>
      )}
      <button
        ref={titleRef}
        type="button"
        aria-pressed={selected}
        aria-expanded={isStop ? selected : undefined}
        onClick={onSelect}
        className="block w-full rounded-lg px-3 py-2 text-left transition-colors hover:bg-neutral-900/50"
      >
        {/* Narrower than 200 CSS px (a phone at Safari's aA 300 %) the leg distance drops under the name rather than squeezing it to nothing. */}
        <span className="flex items-baseline justify-between gap-3 max-[200px]:flex-wrap">
          <span className="pt-value min-w-0 text-neutral-100">
            {/* The space before a badge is the margin after what comes before it, so a badge that wraps lines up with the name. */}
            <span className="mr-2">{name}</span>
            {/* A place to break before the badges: on a very narrow screen they go to the next line instead of sticking out past the edge. */}
            <wbr />
            {isStop && stopType && (
              <span data-charger-type className="mr-2 inline-block max-w-full rounded-sm bg-neutral-800 px-1.5 py-0.5 text-[11px] font-normal uppercase tracking-wide text-neutral-300 [overflow-wrap:anywhere]">{chargerLabel(stopType)} · {Math.round(w.MaxPowerKW)} kW</span>
            )}
            <wbr />
            {adapter && (
              <span className="rounded-sm bg-neutral-800 px-1.5 py-0.5 text-[11px] font-normal uppercase tracking-wide text-neutral-300">adapter</span>
            )}
          </span>
          {(leg > 0 || (time && time.driveSec > 0 && !unreached)) && (
            <span data-leg-drive className="pt-sub shrink-0 whitespace-nowrap text-neutral-400">
              {time && time.driveSec > 0 && !unreached && <span className="max-[200px]:hidden">{formatDuration(time.driveSec).replace(/ 0m$/, "")}{leg > 0 && " · "}</span>}
              {leg > 0 && <>{distanceIn(leg, distanceUnit).toFixed(0)} <Unit>{distanceUnit}</Unit></>}
            </span>
          )}
        </span>
        <span className="pt-sub mt-0.5 flex flex-wrap items-baseline gap-x-3 text-neutral-400">
          {kind === "start" && (
            <span>
              {dep && <span>{dep}</span>} depart{w.DepartureSoC > 0 && <> at <span className="text-neutral-200">{w.DepartureSoC.toFixed(0)}<Unit>%</Unit></span></>}
            </span>
          )}
          {isStop && unreached && <span data-not-reached className="text-rose-300">Not reached</span>}
          {isStop && !unreached && (
            <>
              {raised ? <span data-charge-raised className="basis-full text-amber-300">{raised}</span>
                : w.ChargeLonger && <span data-charge-to className="text-neutral-200">Charge to {w.DepartureSoC.toFixed(0)}<Unit>%</Unit></span>}
              <span>
                <Stay arrive={stayArr} leave={dep} />
                <span className="text-neutral-200">
                  {(arr || dep) && " · "}{Math.round(w.ChargeDurationSec / 60)} <Unit>min</Unit>
                  {raised ? " or more" : w.ChargeLonger && <span className="text-amber-300">, {longerNote(w.ChargeLonger)}</span>}
                </span>
              </span>
              {costText != null && <span data-stop-cost className="text-neutral-200">{costText}{w.ChargeLonger ? " or more" : ""}</span>}
              {weatherTags.length > 0 && <span data-leg-weather>{weatherTags.join(" · ")}</span>}
            </>
          )}
          {kind === "via" && unreached && <span data-not-reached className="text-rose-300">Not reached</span>}
          {kind === "via" && !unreached && (
            <>
              <span className="rounded-sm bg-neutral-800 px-1.5 py-0.5 text-[11px] uppercase tracking-wide text-neutral-300">Your stop</span>
              {/* Passing through takes no time: one time, not the same one twice. */}
              <Stay arrive={time && plainDep !== plainArr ? stayArr : arr} leave={time && plainDep !== plainArr ? dep : ""} />
              <span>The route passes through it</span>
            </>
          )}
          {kind === "end" && unreached && <span data-not-reached className="text-rose-300">Not reached</span>}
          {kind === "end" && !unreached && (() => {
            // Rivian's own figure: the served arrival is the corrected one where the two differ.
            const own = w.PlannedArrivalSoC ?? w.ArrivalSoC;
            // The correction is used whenever it is there, 0 included: it clamps at 0 and the worst case must not read softer on the row than on the gauge.
            const shown = correctedArrival ?? w.ArrivalSoC;
            const low = correctedArrival != null ? reserve != null && correctedArrival < reserve : underReserve(w.ArrivalSoC, reserve);
            const differs = correctedArrival != null && own > 0 && Math.round(shown) !== Math.round(own);
            const nw = correctedArrival != null ? "whitespace-nowrap" : undefined;
            return (
              <span>
                {/* plan_v2: the target and the planner's own figure each take a line, so none starts or ends on a dot. */}
                <span data-arrival-piece className={nw}>{arr && <>{arr}{later && " ·"} </>}arrive{(correctedArrival != null || own > 0) && <> at <span className={low ? "text-amber-300" : "text-neutral-200"} data-under-reserve={low ? "" : undefined} title={low ? `Under your ${Math.round(reserve ?? 0)}% target` : undefined}>{shown.toFixed(0)}<Unit>%</Unit></span></>}</span>
                {(correctedArrival != null || own > 0) && <>
                  {low && <>{" "}<span data-arrival-piece className="block text-amber-300">under your {Math.round(reserve ?? 0)}% target</span></>}
                  {differs && <>{" "}<span data-rivian-arrival data-arrival-piece className="pt-sub block text-neutral-500">Rivian's planner: {own.toFixed(0)}%</span></>}
                </>}
              </span>
            );
          })()}
        </span>
        {weatherTags.length > 0 && (!isStop || unreached) && (
          <span data-leg-weather className="pt-sub mt-0.5 block text-neutral-400">{weatherTags.join(" · ")}</span>
        )}
        {isStop && !unreached && (
          <span className="pt-sub mt-1.5 flex items-center gap-2 text-neutral-400" data-plan-soc>
            <span className="w-10 shrink-0 text-right max-[200px]:w-auto">{inSoc.toFixed(0)}<Unit>%</Unit></span>
            <span className="relative h-1.5 flex-1 rounded-full bg-neutral-800/70" aria-hidden>
              <span className="absolute inset-y-0 rounded-full bg-amber-400" style={{ left: `${inSoc}%`, width: `${Math.max(1, outSoc - inSoc)}%` }} />
              <span className="absolute inset-y-0 left-0 rounded-full bg-neutral-600" style={{ width: `${inSoc}%` }} />
            </span>
            <span className="w-10 shrink-0 text-neutral-200 max-[200px]:w-auto">{outSoc.toFixed(0)}<Unit>%</Unit></span>
          </span>
        )}
      </button>
      {detail && !unreached && (
        <dl data-plan-stop-detail className="pt-sub mx-3 mb-2 mt-1 grid grid-cols-2 gap-x-4 gap-y-2 rounded-lg border border-neutral-800 p-3">
          {weatherNote && weatherNote.length > 0 && (
            <div data-leg-weather-note className="col-span-2">
              <dt className="ui-label">Leg to here</dt>
              <dd className="text-neutral-300">{weatherNote.map((l) => <span key={l} className="block">{l}</span>)}</dd>
            </div>
          )}
          {stopCost && (
            <div className="col-span-2">
              <dt className="ui-label">Charger</dt>
              <dd className="pt-value text-neutral-100">
                {stopCost.charger_name || w.Name}
                {stopCost.network_name && <span className="text-neutral-400"> · {stopCost.network_name}</span>}
              </dd>
            </div>
          )}
          <div>
            <dt className="ui-label">Arrive</dt>
            <dd className="pt-value text-neutral-100">{arr ? `${arr} · ` : ""}{w.ArrivalSoC.toFixed(0)}<Unit>%</Unit></dd>
          </div>
          <div>
            <dt className="ui-label">Leave</dt>
            <dd className="pt-value text-neutral-100">{dep ? `${dep} · ` : ""}{w.DepartureSoC.toFixed(0)}<Unit>%</Unit></dd>
          </div>
          <div>
            <dt className="ui-label">Charge time</dt>
            <dd className="pt-value text-neutral-100">{Math.round(w.ChargeDurationSec / 60)} <Unit>min</Unit>{w.ChargeLonger && " or more"}</dd>
          </div>
          {stopCost && (
            <div>
              <dt className="ui-label">Energy</dt>
              <dd className="pt-value text-neutral-100">{stopCost.energy_kwh.toFixed(0)}<Unit>kWh</Unit></dd>
            </div>
          )}
          {w.MaxPowerKW > 0 && (
            <div>
              <dt className="ui-label">Max power</dt>
              <dd className="pt-value text-neutral-100">{w.MaxPowerKW.toFixed(0)}<Unit>kW</Unit></dd>
            </div>
          )}
          {stopCost && (
            <div className="col-span-2">
              <dt className="ui-label">Cost</dt>
              <dd className="pt-value text-neutral-100">
                {costText ?? "—"}
                <StopPriceNote stop={stopCost} money={money} className="pt-sub mt-1 font-normal text-neutral-400" />
              </dd>
            </div>
          )}
          {adapter && (
            <div className="pt-sub col-span-2 text-amber-300">Needs a Tesla NACS adapter at this charger.</div>
          )}
        </dl>
      )}
    </li>
    </>
  );
}
