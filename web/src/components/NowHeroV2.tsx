import { useState } from "react";
import { Link } from "react-router-dom";
import { ArcGauge } from "./ArcGauge";
import { PlugPicture } from "./PlugPicture";
import { useColdRange } from "./AmbientTempLine";
import { pickImageForNow, useIsLight, type PlacedImage } from "../lib/vehicleImage";
import { useAmbientTemp } from "../lib/ambientTemp";
import { usePreferences } from "../lib/preferences";
import { clock, type NowView } from "../lib/nowState";
import { useChargePending } from "./NowChargeGraph";
import { chargeAnswer, driveAnswer, parkedAnswer, rangeAtLimit, type NowAnswer } from "../lib/nowAnswer";
import { destinationLeft, type LiveDestination } from "../lib/liveDestination";
import { conditionItems, type CondItem, type SlotWeather } from "./NowSlot";
import { Icon, forwardIcon, infoIcon } from "../icons";

// The redesigned Now hero (design_preview "now_v2"): a status chip, then one card with the gauge, the range,
// one line of context and the temperatures. Same data as the card it replaces; only the layout is new.

export function nowChip(
  v: NowView,
  asleepSinceMs: number | null,
  pillText: string,
  // Charging: which charger ("Home charger"); driving: the reader's unit. The power and the finish time have places of their own on the card.
  // `speed` false: the speed is on the Live page.
  { charger = null, unit = "mi", speed = true }: { charger?: string | null; unit?: "mi" | "km"; speed?: boolean } = {},
): string {
  if (v.kind === "asleep" && asleepSinceMs != null)
    return `Asleep · since ${clock(asleepSinceMs)}`;
  if (v.lastSeenDriving) return `Last seen driving · ${v.lastSeenDriving}`;
  // An old charge or drive says how old it is, where its state stood.
  if (v.stale && (v.kind === "charging" || v.kind === "driving")) return pillText;
  // Plugged in on a charge with no power (starting, or paused): the iPhone's words, and nothing says it is charging.
  if (v.kind === "charging" && v.starting) return "Starting to charge…";
  if (v.kind === "charging") return charger ? `Charging · ${charger}` : "Charging";
  if (v.kind === "driving")
    return speed && v.speedMph != null
      ? `Driving · ${Math.round(unit === "km" ? v.speedMph * 1.609344 : v.speedMph)} ${unit === "km" ? "km/h" : "mph"}`
      : "Driving";
  // Parked or plugged in: the state and since when. A stale or offline truck keeps the pill's own "Last seen ...".
  if (
    (v.kind === "parked" || v.kind === "plugged") &&
    !v.stale &&
    v.stateSinceMs != null
  )
    return `${v.kind === "plugged" ? "Plugged in" : "Parked"} · since ${clock(v.stateSinceMs)}`;
  // The chip names the truck's state, never "Live" (that word is the button to the live view).
  if (pillText === "Live")
    return v.kind === "plugged" ? "Plugged in" : v.kind === "asleep" ? "Asleep" : "Parked";
  return pillText;
}

// Drawn as a flat pill; on touch the link around it is 44 px tall, its extra height taken out of the row by the margins.
// `strong`: the card leaves the graph and the figures to Live, so its way there stands out.
function LiveLink({ pulse, strong = false }: { pulse: boolean; strong?: boolean }) {
  return (
    <Link to="/live" data-testid="now-live-link" className="group pointer-events-auto -my-1.5 inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center pointer-fine:my-0 pointer-fine:min-h-8 pointer-fine:min-w-8">
      <span className={`inline-flex min-h-8 w-full items-center justify-center gap-1.5 rounded-full border px-3 text-xs font-medium shadow-sm transition-colors group-active:scale-95 ${strong ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200 group-hover:border-emerald-400" : "border-neutral-600 bg-neutral-800 text-neutral-100 group-hover:border-neutral-400 group-hover:bg-neutral-700 group-active:bg-neutral-600"}`}>
        {pulse && <span aria-hidden className="h-2 w-2 animate-pulse rounded-full bg-emerald-500 motion-reduce:animate-none" />}
        Live
        <Icon svg={forwardIcon} size={14} className="max-[359px]:hidden" />
      </span>
    </Link>
  );
}

export default function NowHeroV2({
  view,
  idle = false,
  vehicleID,
  chip,
  pillTone,
  ambient,
  cabin,
  tone,
  rows,
  extra,
  footer,
  telemetryLink,
  critical,
  images,
  stateSlot,
  nowMs = 0,
  asleepTodayS = null,
  soft = false,
  graph = null,
  parkedRows = null,
  between = null,
  destination = null,
  parkedChange = null,
  placeRow = false,
  tempsPending = false,
  holdHeight = null,
  holdPending = false,
  bare = false,
  shared = false,
  startsAt = null,
}: {
  // The truck has not been heard from (the view itself keeps the shape of what it was doing).
  idle?: boolean;
  view: NowView;
  vehicleID: string;
  chip: string;
  pillTone: "live" | "warn" | "neutral";
  ambient?: SlotWeather | null;
  cabin: string | null;
  tone: string;
  rows: { k: string; v: string }[];
  extra: React.ReactNode;
  footer: React.ReactNode;
  telemetryLink: boolean;
  critical: boolean;
  // The vehicle's Rivian images; without one, or when it fails to load, the card has no picture.
  images?: PlacedImage[];
  // Design "now_slot": the state's figures in place of the picture (null keeps the picture).
  stateSlot?: React.ReactNode;
  nowMs?: number;
  // While asleep: the seconds asleep today, shown in the conditions row.
  asleepTodayS?: number | null;
  // The answer-first card: the one figure that matters, the ring beside it, then the graph and the figures (two columns from 900 px).
  soft?: boolean;
  graph?: React.ReactNode;
  // Between the answer and the graph: the charger's power, or the drive's way line.
  between?: React.ReactNode;
  // Driving: where the truck's navigation is taking it; `known` false says nothing about it either way.
  destination?: { destination: LiveDestination | null; known: boolean } | null;
  // Parked: the battery lost since parking (the parked graph's series).
  parkedChange?: { value: string; since: string } | null;
  // Parked with the place said as one line: it shares its row with the temperatures.
  placeRow?: boolean;
  // An old reading has no cabin line: the two lines the temperature outside and the wind will take are kept while /now is out.
  tempsPending?: boolean;
  // Parked: the sleep figures as rows, from 900 px.
  parkedRows?: React.ReactNode;
  // The card's height the last time (this kind of card), kept while a graph's series is on its way (`holdPending`, or the charge graph's own read), so
  // the card does not come up short and grow when the series arrives.
  holdHeight?: number | null;
  holdPending?: boolean;
  // Charging, driving, or plugged in and waiting with Live to go to: the state, the ring and the one answer. The rest is on Live.
  bare?: boolean;
  // Charging or driving with Live to go to: no temperatures or third line here, Live says them.
  shared?: boolean;
  // Plugged in and waiting for a schedule: when charging starts, as the answer.
  startsAt?: string | null;
}) {
  const chargePending = useChargePending();
  const hold = holdHeight != null && (holdPending || chargePending) ? { minHeight: holdHeight } : undefined;
  const { temperatureUnit, distanceUnit } = usePreferences();
  const light = useIsLight();
  // Every distance on the card is in the user's unit (the truck reports miles).
  const dist = (mi: number) =>
    `${Math.round(distanceUnit === "km" ? mi * 1.609344 : mi)} ${distanceUnit}`;
  const amb = useAmbientTemp();
  const offline = idle || view.kind === "offline";
  const charging = view.kind === "charging";
  const cold = useColdRange(
    vehicleID,
    amb.enabled && ambient ? ambient.temp_c : null,
  );
  const fullCharge =
    cold && !cold.reason && cold.range_low != null && cold.range_high != null
      ? Math.round((cold.range_low + cold.range_high) / 2)
      : null;
  // While charging: what the limit buys, scaled from the range the truck reports now.
  const atLimit =
    charging && view.limitPct != null && view.soc > 0 && view.rangeMi != null
      ? Math.round((view.rangeMi / view.soc) * view.limitPct)
      : null;
  // With the charging or driving slot the context is in the slot itself; the parked slot keeps the full-charge line and takes the outside
  // temperature into its weather row.
  const parkedSlot = stateSlot != null && (view.kind === "parked" || view.kind === "plugged" || view.kind === "asleep" || (view.kind === "offline" && view.sleeping));
  const subline = stateSlot && ((!parkedSlot && !soft) || view.kind === "driving") ? null : charging
    ? view.limitPct != null
      ? `Charging to ${Math.round(view.limitPct)}%${atLimit != null ? ` · ${dist(atLimit)} when done` : ""}`
      : null
    : fullCharge != null
      ? `Full charge today ${fullCharge} ${distanceUnit}`
      : null;
  const carUrl = pickImageForNow(images, view.kind, light);
  // A Rivian image that fails to load (moved or blocked) leaves the card without a picture instead of a broken one.
  const [failedUrl, setFailedUrl] = useState("");
  const [info, setInfo] = useState(false);
  const chipEl = (
    <span
      data-testid="now-pill"
      data-now-chip
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${
        pillTone === "live" || (charging && !view.stale && !view.starting)
          ? "border-emerald-500/40 text-emerald-300"
          : pillTone === "warn"
            ? "border-amber-500/40 text-amber-300"
            : "border-neutral-700 text-neutral-300"
      }`}
    >
      <span className="min-w-0">{chip}</span>
    </span>
  );
  const parked = stateSlot != null && parkedSlot;
  // The parked slot showed the weather whatever the outside-temperature setting; elsewhere the setting rules.
  const weather = ambient && (parked || amb.enabled) ? ambient : null;
  const items = conditionItems({ weather, tempUnit: temperatureUnit, unit: distanceUnit, nowMs, cabin, asleepTodayS: view.kind === "asleep" || (view.kind === "offline" && view.sleeping) ? asleepTodayS : null, detail: parked });
  const asleepItem = items.find((c) => c.k === "Asleep today");
  const footItem = asleepItem ?? (items.length % 2 === 1 && items.length !== 3 ? items[items.length - 1] : undefined);
  const gridItems = items.filter((c) => c !== footItem);
  const infoBtn = (c: CondItem) =>
    c.info && (
      <button
        type="button"
        aria-label="About the outside temperature"
        data-settle
        aria-expanded={info}
        onClick={() => setInfo((o) => !o)}
        className="pointer-events-auto -my-4 -ml-2 -mr-4 inline-flex p-4 text-neutral-500 hover:text-neutral-300"
      >
        <Icon svg={infoIcon} size={14} />
      </button>
    );
  const picture =
    !stateSlot && carUrl && carUrl !== failedUrl ? (
      view.kind === "plugged" || view.kind === "charging" ? (
        <PlugPicture kw={view.powerKw} className="w-full">
          <img data-testid="now-car" src={carUrl} alt="" loading="lazy" onError={() => setFailedUrl(carUrl)} className="max-h-32 w-full object-contain object-left min-[900px]:max-h-60 min-[900px]:object-center" />
        </PlugPicture>
      ) : (
        <img data-testid="now-car" src={carUrl} alt="" loading="lazy" onError={() => setFailedUrl(carUrl)} className="max-h-32 w-full object-contain object-left min-[900px]:max-h-60 min-[900px]:object-center" />
      )
    ) : null;
  if (soft) {
    const driving = view.kind === "driving";
    const live = !offline && !view.stale;
    const range = view.rangeMi != null ? dist(view.rangeMi) : null;
    const dest = destination?.destination;
    const answer: NowAnswer = startsAt
      ? { label: "Charging starts", big: startsAt, unit: null, sub: "On your schedule", subQuiet: true, rangeUnderRing: false }
      : charging
      ? chargeAnswer({ etaHours: view.etaHours, etaSource: view.etaSource, live, offline: offline || view.starting, limitPct: view.limitPct, range, nowMs })
      : driving
        ? driveAnswer({
            destination: live && dest ? { name: dest.name, eta: dest.eta, left: destinationLeft(dest, distanceUnit) } : null,
            known: live && !!destination?.known,
            range,
          })
        : parkedAnswer({ range, change: parkedChange });
    const whenDone = charging ? rangeAtLimit(view.soc, view.rangeMi, view.limitPct) : null;
    const third = bare || shared
      ? null
      : charging
      ? !offline && !view.starting && whenDone != null && `${dist(whenDone)} when done`
      : !driving && fullCharge != null && (
          <>
            Full charge today {fullCharge} {distanceUnit}
            <span className="sr-only"> (estimate from your own drives)</span>
          </>
        );
    // A range is set as its number with the unit small beside it, as a clock time is with its AM/PM.
    const [big, unit] = answer.unit == null && answer.big.includes(" ") ? answer.big.split(" ") : [answer.big, answer.unit];
    // `whole`: the name and the figure stay together, so only the word after them can wrap away.
    const cond = (c: CondItem, cls = "", whole = false) => (
      <p key={c.k} data-testid={`now-cond-${c.k.split(" ")[0].toLowerCase()}`} className={`flex ${whole ? "min-w-min" : "min-w-0"} max-w-full flex-wrap items-baseline gap-x-1.5 ${cls}`}>
        <span className={whole ? "flex items-baseline gap-x-1.5" : "contents"}>
          <span className="flex items-center text-neutral-400">
            {c.k}
            {infoBtn(c)}
          </span>
          <span className="font-semibold tabular-nums text-neutral-100">{c.v}</span>
        </span>
        {c.note && <span className="text-xs text-neutral-400">{c.note}</span>}
      </p>
    );
    const ordered = [...items].sort((a, b) => Number(b.k === "Cabin") - Number(a.k === "Cabin"));
    // One line of temperatures (each label before its value).
    const condBlock = !bare && !shared && ordered.length > 0 && (
      <div data-testid="now-temps" className="pointer-events-none relative flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
        {ordered.map((c) => cond(c))}
      </div>
    );
    // Parked: where the truck is and the temperature outside share a row; the cabin and the wind go under it.
    const outside = ordered.find((c) => c.k === "Outside");
    const placeBlock = (
      <div data-testid="now-temps" className="relative flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {/* One line: the place keeps its words, and when there is no room for the sky word beside it, that wraps out of sight. The line
            never grows, so neither of the two moves what is under them when it arrives. */}
        <div className="flex min-h-5 basis-full items-start gap-x-4">
          <div className="min-w-0 [&>div]:w-auto">{stateSlot}</div>
          {/* Cut 16 px past the line, not at it, so the (i) keeps its tap target; a wrapped sky word starts below that. */}
          {outside && cond(outside, "pointer-events-none -my-4 h-13 flex-1 content-start justify-end gap-y-4 overflow-hidden py-4", true)}
        </div>
        <span aria-hidden className="h-0 basis-full" />
        {ordered.filter((c) => c !== outside).map((c) => cond(c, "pointer-events-none"))}
        {tempsPending && <span aria-hidden className="h-5 basis-full" />}
      </div>
    );
    const infoText = info && (
      <p className="pointer-events-none relative text-xs text-neutral-400">
        Outside is an estimate, looked up from Open-Meteo for your truck&apos;s location.
      </p>
    );
    const rule = "border-t border-neutral-800 pt-3";
    const left = "min-w-0 min-[900px]:col-start-1";
    // Parked with no graph to draw, the map takes the graph's side on a wide screen, so the card keeps its height.
    const mapBeside = !graph && !charging && !driving ? "min-[900px]:col-start-2! min-[900px]:row-span-6 min-[900px]:row-start-1 min-[900px]:border-t-0 min-[900px]:pt-0" : "";
    return (
      <div
        data-now-v2="true"
        style={hold}
        data-now-tidy="true"
        data-now-soft="true"
        data-ui-hero="true"
        data-live={!live || (charging && view.starting) ? undefined : charging ? "charging" : driving ? "driving" : undefined}
        className={`relative rounded-2xl border bg-neutral-900/60 p-5 ${critical ? "border-rose-500/50" : charging && !view.stale && !view.starting ? "border-emerald-500/30" : "border-neutral-800"}`}
      >
        <div className="pointer-events-none relative z-10 mb-3 flex flex-wrap items-center justify-between gap-3 max-[359px]:gap-2 [&_[data-now-chip]]:min-w-0 max-[430px]:[&_[data-now-chip]]:px-2.5 max-[430px]:[&_[data-now-chip]]:text-xs">
          {chipEl}
          {telemetryLink && (
            <LiveLink strong={bare || shared} pulse={live && ((charging && !view.starting) || driving)} />
          )}
        </div>
        {/* One column on a phone, in this order; from 900 px the graph takes the right side and the last row takes the height left over. */}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-y-3 min-[900px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] min-[900px]:grid-rows-[repeat(5,auto)_1fr] min-[900px]:gap-x-10">
          <div data-testid="now-answer" className={`${left} pointer-events-none relative flex items-center gap-3`}>
            <div className="min-w-0 flex-1">
              <p className="ui-label">{answer.label}</p>
              <p data-testid="now-answer-big" className="whitespace-nowrap text-[2.75rem] font-semibold leading-[1.1] tabular-nums text-neutral-100 max-[359px]:text-[2rem]">
                {big}
                {unit && <>{" "}<span className="text-lg font-normal text-neutral-400">{unit}</span></>}
              </p>
              <p data-testid="now-answer-sub" className={`min-h-5 text-sm [overflow-wrap:anywhere] ${answer.subQuiet ? "text-neutral-400" : "text-neutral-200"}`}>
                {answer.sub}
              </p>
              {/* A card that leaves its figures to Live has no third line to hold room for. */}
              {!bare && !shared && (
                <p data-testid="now-subline" className="min-h-5 text-sm text-neutral-400">
                  {third}
                </p>
              )}
            </div>
            <div className="flex shrink-0 flex-col items-center">
              <ArcGauge
                size={112}
                value={view.soc}
                label={view.soc > 0 ? `Battery ${Math.round(view.soc)} percent` : "Battery level unknown"}
                live={charging && live && !view.starting}
                tone={offline ? "idle" : critical ? "critical" : "ok"}
                limit={view.limitPct}
              >
                {(shown) => (
                  <span className={`font-semibold leading-none tabular-nums ${tone}`}>
                    <span className="text-4xl">{view.soc > 0 ? Math.round(shown) : "—"}</span>
                    <span className="ml-0.5 text-base font-normal text-neutral-400">%</span>
                  </span>
                )}
              </ArcGauge>
              {/* Under the ring, unless the range is the answer itself; its line is kept either way. */}
              {!bare && (
                <p data-testid="now-ring-range" className={`text-sm tabular-nums text-neutral-400 ${answer.rangeUnderRing && range ? "" : "invisible"}`}>
                  {range ?? "—"} range
                </p>
              )}
            </div>
          </div>
          {between && <div className={`${left} pointer-events-none relative`}>{between}</div>}
          {graph && (
            <div className={`pointer-events-none relative min-w-0 ${rule} min-[900px]:col-start-2 min-[900px]:row-span-6 min-[900px]:row-start-1 min-[900px]:flex min-[900px]:flex-col min-[900px]:justify-center min-[900px]:border-l min-[900px]:border-t-0 min-[900px]:pl-10 min-[900px]:pt-0`}>{graph}</div>
          )}
          {parkedRows && <div className={`${left} pointer-events-none relative`}>{parkedRows}</div>}
          {placeRow ? (
            <div className={`${left} ${rule} space-y-2`}>
              {placeBlock}
              {infoText}
            </div>
          ) : (
            <>
              {stateSlot && <div className={`${left} ${rule} empty:hidden ${mapBeside}`}>{stateSlot}</div>}
              {(condBlock || info) && (
                <div className={`${left} ${rule} space-y-2`}>
                  {condBlock}
                  {infoText}
                </div>
              )}
            </>
          )}
        </div>
        <div className="pointer-events-none relative [&_a]:pointer-events-auto [&_button]:pointer-events-auto">{extra}</div>
        {footer}
      </div>
    );
  }
  return (
    <div
      data-now-v2="true"
      style={hold}
      data-now-tidy="true"
      data-ui-hero="true"
      data-live={charging ? "charging" : view.kind === "driving" ? "driving" : undefined}
      className={`relative rounded-2xl border bg-neutral-900/60 p-5 ${critical ? "border-rose-500/50" : charging && !view.stale && !view.starting ? "border-emerald-500/30" : "border-neutral-800"}`}
    >
      {/* The one status line: the state and since when, with the Live button on the same row. */}
      <div className="pointer-events-none relative z-10 mb-4 flex flex-wrap items-center justify-between gap-3 max-[359px]:gap-2 [&_[data-now-chip]]:min-w-0 max-[359px]:[&_[data-now-chip]]:px-2.5 max-[359px]:[&_[data-now-chip]]:text-xs">
        {chipEl}
        {telemetryLink && (
          <LiveLink pulse={charging || view.kind === "driving"} />
        )}
      </div>
      <div className="min-[900px]:grid min-[900px]:grid-cols-[auto_minmax(0,1fr)] min-[900px]:items-center min-[900px]:gap-x-12">
        {/* Battery and range are the hero. */}
        <div className="pointer-events-none relative flex flex-wrap items-center gap-x-5 gap-y-3 min-[900px]:flex-col min-[900px]:flex-nowrap min-[900px]:items-center min-[900px]:gap-3">
          <ArcGauge
            value={view.soc}
            label={view.soc > 0 ? `Battery ${Math.round(view.soc)} percent` : "Battery level unknown"}
            live={charging}
            tone={offline ? "idle" : critical ? "critical" : "ok"}
            limit={charging || view.kind === "plugged" ? view.limitPct : null}
          >
            {(shown) => (
              <span className={`font-semibold leading-none tabular-nums ${tone}`}>
                <span className="text-5xl">{view.soc > 0 ? Math.round(shown) : "—"}</span>
                <span className="ml-0.5 text-lg font-normal text-neutral-400">%</span>
              </span>
            )}
          </ArcGauge>
          <div className="min-w-0 min-[900px]:text-center">
            {view.rangeMi != null && (
              <p>
                <span className="text-2xl font-semibold min-[360px]:text-3xl tabular-nums text-neutral-100">{dist(view.rangeMi)}</span>{" "}
                <span className="text-sm text-neutral-400">range</span>
              </p>
            )}
            {subline && (
              <p data-testid="now-subline" className="mt-1 text-sm text-neutral-400">
                {subline}
                {fullCharge != null && !charging && <span className="sr-only"> (estimate from your own drives)</span>}
              </p>
            )}
          </div>
        </div>
        <div className="mt-4 min-w-0 space-y-4 border-t border-neutral-800 pt-4 min-[900px]:mt-0 min-[900px]:border-t-0 min-[900px]:pt-0 empty:hidden">
          {stateSlot}
          {picture}
          {rows.length > 0 && (
            <dl className="pointer-events-none relative grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              {rows.map((d) => (
                <div key={d.k} className="contents">
                  <dt className="text-neutral-500">{d.k}</dt>
                  <dd className="text-right tabular-nums text-neutral-200">{d.v}</dd>
                </div>
              ))}
            </dl>
          )}
          {items.length > 0 && (
            <div className="pointer-events-none relative space-y-3">
              <div
                data-testid="now-temps"
                className={`grid gap-x-4 gap-y-3 ${gridItems.length === 3 ? "grid-cols-3 gap-x-3" : "grid-cols-2 min-[480px]:grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))]"}`}
              >
                {gridItems.map((c) => (
                  <div key={c.k} data-testid={`now-cond-${c.k.split(" ")[0].toLowerCase()}`} className="min-w-0">
                    <p className="ui-label flex items-center">
                      {c.k}
                      {infoBtn(c)}
                    </p>
                    <p className="text-lg font-semibold tabular-nums text-neutral-100">
                      {c.v}
                      {c.note && <span className="ml-1.5 text-sm font-normal text-neutral-400">{c.note}</span>}
                    </p>
                  </div>
                ))}
              </div>
              {footItem && (
                // The time asleep (or an odd last item) is a footer line, so the grid above always ends evenly.
                <div
                  data-testid={`now-cond-${footItem.k.split(" ")[0].toLowerCase()}`}
                  className="flex items-baseline justify-between gap-3 border-t border-neutral-800 pt-3"
                >
                  <p className="ui-label flex items-center">
                    {footItem.k}
                    {infoBtn(footItem)}
                  </p>
                  <p className="text-lg font-semibold tabular-nums text-neutral-100">
                    {footItem.v}
                    {footItem.note && (
                      <span className="ml-1.5 text-sm font-normal text-neutral-400">{footItem.note}</span>
                    )}
                  </p>
                </div>
              )}
            </div>
          )}
          {info && (
            <p className="pointer-events-none relative text-xs text-neutral-400">
              Outside is an estimate, looked up from Open-Meteo for your truck&apos;s location.
            </p>
          )}
        </div>
      </div>
      <div className="pointer-events-none relative [&_a]:pointer-events-auto [&_button]:pointer-events-auto">{extra}</div>
      {footer}
    </div>
  );
}
