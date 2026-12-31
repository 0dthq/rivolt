import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, type ParkedSeries } from "../lib/api";
import { clock } from "../lib/nowState";
import { useIsLight } from "../lib/vehicleImage";
import { bandDuration, parkedAtLabel, parkedDrawable, parkedChange, parkedText, parkedZone, type ParkedFigure } from "../lib/parkedSeries";
import { GraphHead, HaloDot, Legend, Pill, QuietLine, SoftDefs, SoftLine, labelWidth, easeSteps, softPath, useBox, useSoftId, useSoftInk, type Pt } from "./NowGraphKit";
import { IconShapes, sleepIcon } from "../icons";

// The Now card's "Battery while parked" graph (design_preview "now_parked_graph"), for the parked, plugged and asleep states: the last 24 hours
// of the battery as one continuous soft line (a drive or charge between readings is bridged, not split), each sleep as a soft indigo fill under
// the line with its length, a small amber dot at each wake-up, the start and current values, and "At this rate" once the truck has been parked
// a few hours. The line ends at the card's own battery (the ring) and starts at the first stored reading; the header change is their
// difference. The figures are the server's (GET /parked-series); the iPhone draws the same. Text uses the app's own sizes.

const PAD = { t: 34, b: 26, l: 6, r: 10 };
const BAR = 5;
const LABEL_MIN_W = 58;

// How long the chip waits for the series before it falls back to the state's own parked time.
const SERIES_WAIT_MS = 3000;

// A saved answer from before the truck moved this far, or before it took this much charge, shows an earlier stretch.
const MOVED_KM = 0.5;
const CHARGED_PCT = 1;

// The series for the card. A saved answer for the same truck is drawn at once on return and the new one replaces it (a slow or failed
// read keeps it), unless the truck has moved or charged since it was read. series is null with no line to draw.
// pending: nothing saved and no answer yet, so the graph holds its place (the card must not fall back to its other layout meanwhile). No
// time limit on it: a place given up while the month shows and taken back with the answer moves the page twice.
// waiting is true from the enable until an answer asked for after it, a failure, or SERIES_WAIT_MS: the chip shows no time meanwhile, so
// it never changes by hours as the answer arrives. fresh: the series shown is such an answer.
export function useParkedSeries(vehicleID: string, enabled: boolean, odometerKm = 0, soc = 0): { series: ParkedSeries | null; pending: boolean; waiting: boolean; fresh: boolean } {
  const odometer = useRef(odometerKm);
  odometer.current = odometerKm;
  const q = useQuery({
    queryKey: ["parked-series", vehicleID],
    queryFn: async () => ({ series: await backend.vehicleParkedSeries(vehicleID, parkedZone()), odometerKm: odometer.current }),
    enabled,
    refetchInterval: 60_000,
    retry: 0,
    // Every enable asks again (the app default keeps an answer fresh for 30 s, which would hold the chip to its timeout).
    staleTime: 0,
  });
  // The moment this truck's series was last switched on; a new truck or a later re-enable starts a new wait.
  const key = `${enabled}|${vehicleID}`;
  const [gate, setGate] = useState({ key, at: Date.now() });
  if (gate.key !== key) setGate({ key, at: Date.now() });
  const [lateFor, setLateFor] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => setLateFor(gate.at), SERIES_WAIT_MS);
    return () => clearTimeout(t);
  }, [enabled, gate.at]);
  const fresh = q.dataUpdatedAt >= gate.at;
  const answered = fresh || q.errorUpdatedAt >= gate.at;
  const moved = !!q.data && q.data.odometerKm > 0 && odometerKm > 0 && Math.abs(odometerKm - q.data.odometerKm) > MOVED_KM;
  const points = q.data?.series?.points;
  const charged = !!points?.length && soc - points[points.length - 1].soc > CHARGED_PCT;
  // An answer still good for where the truck is now, with or without a graph in it: nothing to hold a room for.
  const known = !!q.data && (fresh || !(moved || charged));
  const saved = known ? q.data!.series : null;
  return {
    series: enabled && parkedDrawable(saved) ? saved : null,
    pending: enabled && !known && !answered,
    waiting: enabled && !answered && lateFor !== gate.at,
    fresh,
  };
}

// The room under the header, the same for the placeholder and the graph, so the graph's arrival moves nothing: what an answer leaves out (the
// projection, a tile) goes to the plot, which is never shorter than 9.5rem (the labels on it need that much). Narrower than 375 px a tile's
// value takes a second line, so the room is a line taller there.
const BODY_ROOM = "min-h-[18.25rem] max-[374px]:min-h-[19.25rem] min-[900px]:min-h-[20rem]";

// The header keeps the whole legend's width, so it takes as many lines before the answer as after it (two on a narrow phone).
const LegendRoom = ({ children = "\u00a0" }: { children?: React.ReactNode }) => (
  <span className="flex justify-end text-xs" style={{ minWidth: "8.5rem" }}>
    {children}
  </span>
);

// The graph's place while its first answer is on the way: the header, the plot, (on a phone) the three tiles and the projection line, at their own heights.
export function ParkedGraphPlaceholder({ old = false }: { old?: boolean }) {
  return (
    <div data-testid="now-parked-pending" className="flex min-w-0 flex-col min-[900px]:h-full">
      <GraphHead title="Battery while parked" change={null} right={<LegendRoom />} />
      <div className={`flex flex-col min-[900px]:flex-1 ${BODY_ROOM}`}>
        <div className="h-[9.5rem] min-[900px]:h-auto min-[900px]:min-h-[18rem] min-[900px]:flex-1" />
        <div className={`mt-3 min-[900px]:hidden ${old ? "h-14" : "h-[6.75rem]"}`} />
        {/* An old reading draws no projection line. */}
        {!old && <div className="mt-3 hidden h-5 min-[900px]:block" />}
      </div>
    </div>
  );
}

const ms = (iso: string) => Date.parse(iso);

// The chart's text is in rem, so at a larger text setting its labels need more room: the optional ones give way, never overlap.
function useTextScale(): number {
  return (typeof document !== "undefined" ? parseFloat(getComputedStyle(document.documentElement).fontSize) || 16 : 16) / 16;
}

export function ParkedGraph({ series, unit, nowPct, oldAt = null, chipMs = null, plugged = false }: { series: ParkedSeries; unit: "mi" | "km"; nowPct: number | null; oldAt?: number | null; chipMs?: number | null; plugged?: boolean }) {
  const [ref, { w, h }] = useBox();
  const light = useIsLight();
  const ink = useSoftInk();
  const id = useSoftId();
  const text = parkedText(series, unit);
  const scale = useTextScale();
  const t0 = ms(series.from);
  const t1 = ms(series.to);
  // The card's battery is the end of the line: the stored readings, then the ring's value at now.
  const stored = series.points;
  const pts = nowPct != null && nowPct > 0 ? [...stored.filter((p) => t1 - ms(p.t) > 60_000), { t: series.to, soc: nowPct, seg: stored[stored.length - 1].seg }] : stored;
  const first = pts[0];
  const last = pts[pts.length - 1];
  const hi = Math.max(...pts.map((p) => p.soc));
  const lo = Math.min(...pts.map((p) => p.soc));
  const span = Math.max(hi - lo, 4);
  // The line rides the upper half so the sleep spans and their labels sit under it.
  const yHi = hi + span * 0.15;
  const yLo = lo - span * 1.1;
  const base = h - PAD.b;
  const sx = (t: number) => PAD.l + ((t - t0) / (t1 - t0)) * (w - PAD.l - PAD.r);
  const sy = (v: number) => PAD.t + (1 - (v - yLo) / (yHi - yLo)) * (base - PAD.t);
  const bar = light ? "#6366f1" : "#a5b4fc";
  const amber = ink.warm;

  const wakeAt = new Set(series.wakes.map((k) => ms(k.t)));
  const markerPt = pts.find((p) => p.seg === last.seg);
  // The readings that carry a dot or a label stay on the line when it is eased: the wake-ups, the first and last, and the parked marker's.
  const line: Pt[] = pts.map((p, i) => ({ x: sx(ms(p.t)), y: sy(p.soc), pin: i === 0 || i === pts.length - 1 || wakeAt.has(ms(p.t)) || p === markerPt }));
  const lx = sx(ms(last.t));
  const ly = sy(last.soc);
  const fx = sx(ms(first.t));
  const parkedMs = series.parked_since ? ms(series.parked_since) : null;
  const parkedX = parkedMs != null && parkedMs > t0 && parkedMs < t1 ? sx(parkedMs) : null;
  const parkedLabel = parkedMs != null ? parkedAtLabel(parkedMs) : null;
  // Only readings from the parked marker on count toward the change: a drive or a charge earlier in the window is not "while parked".
  const curSeg = pts.filter((p) => p.seg === last.seg);
  const sinceIn = parkedMs != null && parkedMs > t0 ? parkedMs : null;
  // The start label sits on the reading the header measures from: the parked marker's, else the window's first.
  const start = sinceIn != null ? curSeg[0] : first;
  const change = parkedChange(start.soc, last.soc, sinceIn);
  // The start value is left out when it would repeat the current one or sit on top of it: the header already gives the change.
  const startX = sx(ms(start.t));
  const showStart = start.soc.toFixed(1) !== last.soc.toFixed(1) && lx - startX >= 60;
  const startRight = sinceIn != null && lx - startX < 90;
  const sleepBase = base - BAR - 3;
  // The picture reads as "while parked": what came before the parked marker (a drive, a charge, an earlier parking) is dimmed.
  const dimTo = parkedX != null && parkedX > PAD.l ? parkedX : 0;
  const linePath = softPath(easeSteps(line));
  const valueLeft = lx - PAD.l > 60;
  // The current value sits left of and below the dot, and drops below any reading of the line under it (a dip right before "now").
  const under = Math.min(Math.max(ly + 22, ...line.filter((q) => q.x > lx - 56 && q.x < lx).map((q) => q.y + 18)), sleepBase - 14);
  // With the line low, under it is where the sleeps say how long they were: there the value is lifted just clear of those labels, never
  // above the line, so it stays by its dot whatever the line did before it.
  const valueW = `${Math.round(last.soc)}%`.length * 8.4 * scale;
  const valueL = valueLeft ? lx - 10 - valueW : lx + 10;
  const onSleepLabel =
    under > sleepBase - 7 - 16 * scale &&
    series.sleeps.some((sl) => {
      const a = sx(Math.max(ms(sl.from), t0));
      const b = sx(Math.min(ms(sl.to), t1));
      const half = ((bandDuration((Math.min(ms(sl.to), t1) - Math.max(ms(sl.from), t0)) / 1000).length + 2) * 6.6 * scale) / 2;
      return b - a > LABEL_MIN_W * scale && (a + b) / 2 + half > valueL && (a + b) / 2 - half < valueL + valueW;
    });
  const overLine = Math.max(ly, ...line.filter((q) => q.x >= valueL && q.x <= valueL + valueW).map((q) => q.y)) + 13;
  const valueY = onSleepLabel ? Math.max(base - BAR - 10 - 17 * scale, overLine) : under;
  // The "Parked 5:20 PM" pill is the one place the parked time always shows, so near an edge it is moved inside, never left out.
  const pillW = labelWidth(parkedMs != null && chipMs != null && Math.abs(parkedMs - chipMs) < 10 * 60_000 ? "Parked" : (parkedLabel ?? ""));
  // Near the right edge (a short parked stretch) the pill ends at the card edge instead of being left out; the marker line still points at the time.
  const pillEnd = parkedX != null && parkedX + pillW / 2 > w - PAD.r;
  // The chip over the graph already says this time: the marker then needs only its name.
  const pill = parkedX == null || plugged ? null : parkedMs != null && chipMs != null && Math.abs(parkedMs - chipMs) < 10 * 60_000 ? "Parked" : parkedLabel;
  // An old reading's edge names its time, where that time stands on the axis (left out before the labels at the left).
  const oldX = oldAt != null ? Math.min(sx(oldAt), w - PAD.r) : null;
  const showMid = w >= 240 * scale && (oldX == null || oldX - 70 * scale > (PAD.l + w - PAD.r) / 2 + 20);
  const ariaLabel = `Battery while ${plugged ? "plugged in" : "parked"}, ${Math.round(start.soc)}% ${sinceIn != null ? `at ${clock(sinceIn)}` : "24 hours ago"} to ${Math.round(last.soc)}% ${oldAt != null ? "last known" : "now"}, ${change.value.replace("−", "minus ")} ${change.since}, ${series.sleeps.length} ${series.sleeps.length === 1 ? "sleep" : "sleeps"}, ${series.wakes.length} ${series.wakes.length === 1 ? "wake-up" : "wake-ups"}`;

  return (
    <div data-testid="now-parked-graph" className="flex min-w-0 flex-col min-[900px]:h-full">
      {/* The loss since parking is the card's answer, above; the header row holds the legend. */}
      <GraphHead
        title={plugged ? "Battery while plugged in" : "Battery while parked"}
        change={null}
        right={
          <LegendRoom>
          {/* With nothing to name, the room keeps its blank line. */}
          {series.sleeps.length + series.wakes.length > 0 ? (
            <Legend
              bare
              items={[
                ...(series.sleeps.length > 0 ? [{ swatch: "dot" as const, color: bar, label: "asleep" }] : []),
                ...(series.wakes.length > 0 ? [{ swatch: "dot" as const, color: amber, label: "woke up" }] : []),
              ]}
            />
          ) : undefined}
          </LegendRoom>
        }
      />
      <div className={`flex flex-col min-[900px]:flex-1 ${BODY_ROOM}`}>
      <div ref={ref} className="relative min-h-[9.5rem] min-w-0 flex-1 min-[900px]:min-h-[14rem]">
        {w > 0 && h > 0 && (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={ariaLabel} className="absolute left-0 top-0 block overflow-visible">
            <SoftDefs id={id} ink={ink} />
            <defs>
              <linearGradient id={`${id}-sleep`} gradientUnits="userSpaceOnUse" x1="0" y1={PAD.t} x2="0" y2={sleepBase}>
                <stop offset="0" stopColor={ink.band} stopOpacity={light ? 0.22 : 0.34} />
                <stop offset="1" stopColor={ink.band} stopOpacity={light ? 0.04 : 0.05} />
              </linearGradient>
            </defs>
            {series.sleeps.map((sl, i) => {
              const a = sx(Math.max(ms(sl.from), t0));
              const b = sx(Math.min(ms(sl.to), t1));
              const sw = Math.max(b - a, 0);
              if (sw < 2) return null;
              const dur = (Math.min(ms(sl.to), t1) - Math.max(ms(sl.from), t0)) / 1000;
              return (
                <g key={`${sl.from}-${i}`} data-testid="now-parked-sleep" opacity={b <= dimTo + 1 ? 0.75 : 1}>
                  <clipPath id={`${id}-sl${i}`}>
                    <rect x={a + 1} y={0} width={Math.max(sw - 2, 1)} height={sleepBase} rx={10} />
                  </clipPath>
                  <path d={`${linePath} L${lx.toFixed(1)} ${sleepBase} L${fx.toFixed(1)} ${sleepBase} Z`} fill={`url(#${id}-sleep)`} fillOpacity={b <= dimTo + 1 ? 0.87 : 1} clipPath={`url(#${id}-sl${i})`} />
                  <rect x={a + 1} y={base - BAR} width={Math.max(sw - 2, 1)} height={BAR} rx={BAR / 2} fill={bar} fillOpacity=".75" />
                  {sw > LABEL_MIN_W * scale && (
                    <g data-testid="now-parked-sleep-label" className="fill-indigo-300">
                      {/* The sleep icon and how long, centred on the stretch together. */}
                      <IconShapes svg={sleepIcon} transform={`translate(${a + sw / 2 - (bandDuration(dur).length * 6.6 * scale) / 2 - 7 * scale} ${base - BAR - 10 - 10 * scale}) scale(${(11 * scale) / 24})`} />
                      <text x={a + sw / 2 + 7 * scale} y={base - BAR - 10} textAnchor="middle" className="text-xs">
                        {bandDuration(dur)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
            {dimTo > 0 && (
              <>
                <line x1={dimTo} x2={dimTo} y1={PAD.t - 4} y2={sleepBase} stroke="currentColor" strokeOpacity=".18" className="text-neutral-400" />
                <QuietLine d={linePath} color={ink.line} />
              </>
            )}
            <clipPath id={`${id}-after`}>
              <rect x={dimTo} y={0} width={w} height={h} />
            </clipPath>
            <g clipPath={`url(#${id}-after)`}>
              <SoftLine id={id} d={linePath} color={ink.line} width={3} />
            </g>
            {series.wakes.map((k) => (
              <g key={k.t} opacity={sx(ms(k.t)) < dimTo ? 0.6 : 1}>
                <HaloDot id={id} x={sx(ms(k.t))} y={sy(k.soc_after)} color={amber} />
              </g>
            ))}
            <HaloDot id={id} x={lx} y={ly} color={ink.line} big />
            {pill && parkedX != null && <Pill x={pillEnd ? w - PAD.r : Math.max(parkedX, PAD.l + pillW / 2)} y={12} text={pill} w={pillW} anchor={pillEnd ? "end" : "middle"} />}
            {showStart && <text x={startX + (startRight ? -4 : 2)} textAnchor={startRight ? "end" : "start"} y={sinceIn != null ? sy(start.soc) + 20 : Math.max(sy(start.soc) - 14, 12)} className="fill-neutral-300 text-xs">
              {`${Math.round(start.soc)}%`}
            </text>}
            <text x={valueLeft ? lx - 10 : lx + 10} y={valueY} textAnchor={valueLeft ? "end" : "start"} className="fill-neutral-100 text-sm font-semibold">
              {`${Math.round(last.soc)}%`}
            </text>
            <text x={PAD.l} y={h - 6} className="fill-neutral-500 text-xs">
              24 h ago
            </text>
            {showMid && (
              <text x={(PAD.l + w - PAD.r) / 2} y={h - 6} textAnchor="middle" className="fill-neutral-500 text-xs">
                12 h
              </text>
            )}
            {(oldX == null || oldX - 60 * scale > PAD.l + 60) && (
              <text x={oldX ?? w - PAD.r} y={h - 6} textAnchor="end" className="fill-neutral-500 text-xs">
                {oldAt != null ? clock(oldAt) : "now"}
              </text>
            )}
          </svg>
        )}
      </div>
      <TilesRow figures={text.figures} />
      {text.projection && oldAt == null && (
        <p data-testid="now-parked-projection" className="mt-3 flex items-start gap-2 text-sm text-neutral-400">
          <i aria-hidden className="mt-2 inline-block h-0.5 w-3.5 shrink-0 rounded" style={{ background: ink.line, opacity: 0.6 }} />
          {text.projection}
        </p>
      )}
      </div>
    </div>
  );
}

// The phone's tiles (up to three, filling the row), under the graph; from 900 px the same figures are rows beside the ring (ParkedRows).
function TilesRow({ figures }: { figures: ParkedFigure[] }) {
  const scale = useTextScale();
  if (figures.length === 0) return null;
  return (
    <div data-testid="now-parked-tiles" className={`mt-3 grid gap-2 min-[900px]:hidden max-[359px]:grid-cols-1 ${scale > 1.25 || figures.length === 1 ? "grid-cols-1" : figures.length === 2 ? "grid-cols-2" : "grid-cols-3"}`}>
      {figures.map((f) => (
        <div key={f.id} data-testid={`now-parked-tile-${f.id}`} className="min-w-0 rounded-2xl bg-neutral-800/50 px-2.5 py-2.5">
          <p className="text-sm font-semibold tabular-nums text-neutral-100">{f.value}</p>
          <p className="text-xs text-neutral-400">{f.tileNote || f.label}</p>
        </div>
      ))}
    </div>
  );
}

// The desktop's rows (from 900 px), in the left half under the ring and range.
export function ParkedRows({ series, unit }: { series: ParkedSeries; unit: "mi" | "km" }) {
  const figures = parkedText(series, unit).figures;
  if (figures.length === 0) return null;
  return (
    <dl data-testid="now-parked-rows" className="hidden divide-y divide-neutral-800/60 min-[900px]:block" style={{ minHeight: 110 }}>
      {figures.map((f) => (
        <div key={f.id} data-testid={`now-parked-row-${f.id}`} className="flex items-baseline justify-between gap-3 py-2">
          <dt className="text-sm text-neutral-400">{f.rowLabel}</dt>
          <dd className="text-right text-sm font-semibold tabular-nums text-neutral-100">
            {f.rowValue}
            {f.note && f.id !== "asleep" && <span className="ml-1.5 text-xs font-normal text-neutral-400">{f.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}
