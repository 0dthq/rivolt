import { useKeptRoom } from "../lib/useSettled";
import { createContext, useContext, type ReactNode } from "react";
import { chargeFinishMs, clock } from "../lib/nowState";
import { useDesignPreview } from "../lib/config";
import { chargePulseState, PulseBolt } from "./ChargePulse";
import { formatTemperature, type TemperatureUnit } from "../lib/preferences";
import { useOpenChargeSeries } from "./LiveChargeGraph";
import { GraphHead, HaloDot, Pill, SoftDefs, SoftFill, SoftLine, labelWidth, softPath, textScale, thin, useBox, useSoftId, useSoftInk, type Pt } from "./NowGraphKit";

// The Now card's charging graph (design_preview "now_charge_graph"): the open charge's battery alone, one soft line from plug-in to now
// and, when the card has a finish time, the way on to the limit as a soft dotted continuation ending in a pill that names the level. The
// charger's power and the battery's temperature have rows of their own (Measure). The series are the Live page's (stored samples, no
// Rivian call), read at its 30 s pace. Under two minutes of samples it says so instead of drawing a stub.
const MIN_SPAN_MS = 120_000;
// The session so far takes its true share of the whole charge (so far plus what is left), but never less than this share of the width, so a
// charge that has just started still shows its start readably.
const MIN_HISTORY_SHARE = 0.25;
const PAD = { t: 28, b: 22, l: 6, r: 10 };

// The open charge's series, read once for the card: the graph draws it and the temperatures row takes the pack's reading from it.
const SeriesContext = createContext<ReturnType<typeof useOpenChargeSeries> | null>(null);

export function ChargeSeriesProvider({ vehicleId, enabled, asOfMs, children }: { vehicleId: string; enabled: boolean; asOfMs?: number; children: ReactNode }) {
  return <SeriesContext.Provider value={useOpenChargeSeries(vehicleId, enabled, asOfMs)}>{children}</SeriesContext.Provider>;
}

// Whether the charge's series is still on its way (the card keeps its height until it has answered).
export function useChargePending(): boolean {
  return useContext(SeriesContext)?.pending ?? false;
}

// The battery temperature's line needs two stored readings and the newest not older than this (a stale reading draws no row).
const PACK_FRESH_MS = 15 * 60_000;
// Its own y scale (the range is a few degrees), never tighter than this many degrees Celsius so a flat pack stays flat.
const PACK_MIN_SPAN_C = 3;

const kwText = (kw: number) => kw.toFixed(kw < 10 ? 1 : 0);

// One measure of the charge beside its own slim line: the value now (large for the charger's power, the card's second main figure; small
// for the battery's temperature), under it its name and where it started, and the line over its own time span across the rest of the card.
// The figure's column has a fixed width and the row a fixed height, so nothing moves when the value or the line arrives.
function Measure({ value, unit, note, pts, minSpan, color, big, testid, label, extra = null, wideNote = null }: { value: string | null; unit: string | null; note: string; pts: Pt[]; minSpan: number; color: string; big: boolean; testid: string; label: string; extra?: ReactNode; wideNote?: string | null }) {
  const [ref, { w, h }] = useBox();
  const x0 = pts[0]?.x ?? 0;
  const x1 = pts[pts.length - 1]?.x ?? 0;
  const lo = Math.min(...pts.map((p) => p.y));
  const hi = Math.max(...pts.map((p) => p.y));
  const span = Math.max(hi - lo, minSpan);
  const mid = (lo + hi) / 2;
  const line = pts.length > 1 && x1 > x0 && w > 0 ? thin(pts).map((p) => ({ x: 3 + ((p.x - x0) / (x1 - x0)) * (w - 8), y: h / 2 - ((p.y - mid) / span) * (h - 10) })) : [];
  const end = line[line.length - 1];
  const spark = (
    <div ref={ref} className={`min-w-0 flex-1 ${big ? "h-10" : "h-7"}`}>
        {end && (
          <svg aria-hidden width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block overflow-visible" data-testid={`${testid}-line`}>
            <path d={softPath(line)} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" strokeOpacity=".9" />
            <circle cx={end.x} cy={end.y} r={3} fill={color} />
          </svg>
        )}
      </div>
  );
  // A note too long for the figure's column takes the card's width under both.
  if (wideNote)
    return (
      <div data-testid={testid} role="group" aria-label={label} className="min-w-0">
        <div className="flex min-w-0 items-center gap-3">
          <p className="w-[8.75rem] max-w-full shrink-0 text-sm font-semibold tabular-nums text-neutral-100">{value ?? "–"}</p>
          {spark}
        </div>
        <p className="text-xs tabular-nums text-neutral-400">
          {note} · <span data-testid="now-cells">{wideNote}</span>
        </p>
      </div>
    );
  return (
    <div data-testid={testid} role="group" aria-label={label} className="flex min-w-0 items-center gap-3">
      <div className="w-[8.75rem] max-w-full shrink-0">
        <p data-testid={big ? "now-slot-big" : undefined} className={`whitespace-nowrap font-semibold tabular-nums text-neutral-100 ${big ? "text-[2.75rem] leading-[1.1]" : "text-sm"}`}>
          {value ?? "–"}
          {unit && <span className="ml-1 text-base font-normal text-neutral-400">{unit}</span>}
          {extra}
        </p>
        <p className="whitespace-nowrap text-xs tabular-nums text-neutral-400 max-[359px]:whitespace-normal">{note}</p>
      </div>
      {spark}
    </div>
  );
}

// The charger's power, right under the finish time, from the first second (a dash holds its place until the truck says one).
export function ChargePowerRow({ powerKw }: { powerKw: number | null }) {
  const series = useContext(SeriesContext);
  const ink = useSoftInk();
  // Design "charge_pulse": the bolt beside the figure while power flows.
  const pulse = chargePulseState(useDesignPreview("charge_pulse"), powerKw, false);
  const pts = series?.open ? series.power : [];
  // Only the live reading: a stored sample is the past. Without one there is no row.
  const now = powerKw;
  const from = pts.length > 1 ? pts[0].y : null;
  if (now == null) return null;
  return (
    <Measure
      testid="now-charge-power"
      big
      value={kwText(now)}
      unit="kW"
      note={`Power${from != null && kwText(from) !== kwText(now) ? ` · from ${kwText(from)} kW` : ""}`}
      label={`Charging power ${kwText(now)} kilowatts`}
      pts={pts}
      minSpan={Math.max(...pts.map((p) => p.y), 1) * 0.25}
      color={ink.quiet}
      extra={<PulseBolt state={pulse} />}
    />
  );
}

function packRead(series: { packLine: { x: number; y: number }[] } | null, sinceMs: number | null, nowMs: number) {
  const read = sinceMs == null ? [] : (series?.packLine ?? []).filter((p) => p.x >= sinceMs);
  return read.length >= 2 && nowMs - read[read.length - 1].x <= PACK_FRESH_MS ? read : [];
}

// The battery's temperature: only the measured part, with two readings of which the newest is recent. No flat fake line; without them
// (and while the graph is still collecting, `sinceMs` null) there is no row.
function PackRow({ nowMs, sinceMs, tempUnit, room = false, cells = null }: { nowMs: number; sinceMs: number | null; tempUnit: TemperatureUnit; room?: boolean; cells?: string | null }) {
  const series = useContext(SeriesContext);
  const ink = useSoftInk();
  const pts = packRead(series, sinceMs, nowMs);
  const last = pts[pts.length - 1];
  const now = last ? formatTemperature(last.y, tempUnit) : null;
  const delta = last ? Math.round((last.y - pts[0].y) * (tempUnit === "f" ? 1.8 : 1)) : 0;
  if (!last)
    return cells ? (
      <p data-testid="now-cells" className={`mt-2 text-xs tabular-nums text-neutral-400 ${room ? "h-9" : ""}`}>
        Battery {cells}
      </p>
    ) : room ? (
      <div aria-hidden className="mt-2 h-9" />
    ) : null;
  return (
    <div className="mt-2">
      <Measure
        testid="now-charge-graph-pack"
        big={false}
        value={now}
        unit={null}
        note={`Battery · from ${formatTemperature(pts[0].y, tempUnit)}`}
        wideNote={cells}
        label={`Battery temperature ${now} now, ${delta === 0 ? "unchanged" : `${delta > 0 ? "up" : "down"} ${Math.abs(delta)} degrees`} over the charge`}
        pts={pts}
        minSpan={PACK_MIN_SPAN_C}
        color={ink.pack}
      />
    </div>
  );
}

export function NowChargeGraph({ nowMs, nowPct, targetPct, etaHours, tempUnit = "c", old = false, offline = false, cells = null }: { nowMs: number; nowPct: number; targetPct: number | null; etaHours: number | null; tempUnit?: TemperatureUnit; old?: boolean; offline?: boolean; cells?: string | null }) {
  const series = useContext(SeriesContext);
  const { open, soc, startPct } = series ?? { open: undefined, soc: [], startPct: null };
  const [ref, { w, h }] = useBox();
  const ink = useSoftInk();
  const id = useSoftId();
  // Design "charge_pulse": the live end of the battery line pulses while power flows.
  const pulseKey = useDesignPreview("charge_pulse");
  // The battery temperature's row, once seen, is kept in the room of a graph that has gone; one never drawn adds nothing to it.
  const rowKept = useKeptRoom(!!open && packRead(series, soc[0]?.x ?? null, nowMs).length > 0, series?.kept ? "row" : null);
  // A record that was on the page and has gone: not one still to be written.
  const had = useKeptRoom(!!open, series ? "record" : null);
  // With no record the graph is collecting, unless there is nothing to wait for: an old reading, a record taken away, a read that failed.
  const nothing = !open && (old || had || !!series?.failed);
  // While the charge or its samples are on the way, the drawn graph's rows are kept, so what is under them does not move when they arrive.
  if (series?.pending && (!open || soc.length === 0)) {
    return (
      <div data-testid="now-charge-graph-pending" className="flex min-w-0 flex-col">
        <GraphHead title="Battery while charging" change={null} right={<span className="block text-sm">&nbsp;</span>} />
        <div className="h-[104px] min-[900px]:h-[200px]" />
        <div className="mt-2 h-9" />
      </div>
    );
  }
  // Once the page was seen with the room in it, the room stays: a read that failed for good says so, and a later refresh fills it.
  if (nothing || (series?.waited && series.failed && soc.length === 0)) {
    return (
      <div data-testid="now-charge-graph-failed" className="flex min-w-0 flex-col">
        <GraphHead title="Battery while charging" change={null} right={<span className="block text-sm">&nbsp;</span>} />
        <div className="relative">
          <div className="h-[104px] min-[900px]:h-[200px]" />
          {(series?.waited || rowKept || (!open && !had)) && <div className="mt-2 h-9" />}
          <p className="absolute inset-0 flex items-center justify-center text-center text-xs text-neutral-400">{series?.failed ? "Couldn't load this graph." : "Nothing to graph yet."}</p>
        </div>
      </div>
    );
  }
  // No charge on record yet (the truck says it is charging before the charge is written): collecting, not an empty row in the card.
  const first = soc[0];
  const last = soc[soc.length - 1];
  if (!first || !last || soc.length < 3 || last.x - first.x < MIN_SPAN_MS) {
    // The same three rows as the drawn graph (header, the plot's place, the temperature row), so nothing moves when the line arrives.
    return (
      <div data-testid="now-charge-graph-collecting" className="flex min-w-0 flex-col">
        <GraphHead title="Battery while charging" change={null} right={<span className="block text-sm">&nbsp;</span>} />
        <p className="flex h-[104px] items-center text-xs text-neutral-400 min-[900px]:h-[200px]">Collecting this charge's first minutes. The graph appears shortly.</p>
        <PackRow cells={cells} nowMs={nowMs} sinceMs={null} tempUnit={tempUnit} room={series?.waited || !open} />
      </div>
    );
  }
  const target = targetPct != null && targetPct > nowPct ? targetPct : null;
  // The estimate ends at the card's own finish time (chargeFinishMs: the shown whole minutes from now, never from the last stored sample).
  const endX = target != null && etaHours != null && etaHours > 0 ? chargeFinishMs(etaHours, nowMs) : null;
  const pulse = chargePulseState(pulseKey, series?.power[series.power.length - 1]?.y ?? null, false) === "charging" && !old;
  // The two numbers the graph shows are the first stored reading and the card's own battery figure (the ring), so the change is exactly their difference.
  const startShown = Math.round(startPct ?? first.y);
  const nowShown = Math.round(nowPct);
  const gained = nowShown - startShown;
  // The time axis is to scale (the session so far against the time left) down to the floor; past it the dotted way on is shortened and the
  // pill carries the finish time.
  const elapsed = last.x - first.x;
  const share = endX != null ? Math.max(elapsed / (elapsed + Math.max(endX - last.x, 1)), MIN_HISTORY_SHARE) : 1;
  const x1 = endX != null ? last.x + (elapsed * (1 - share)) / share : last.x;
  const hi = Math.max(last.y, target ?? 0, ...soc.map((p) => p.y));
  const lo = Math.min(...soc.map((p) => p.y));
  // The y range is the data's own: a little under the start and a little over the target, so the lines use the height.
  const span = Math.max(hi - lo, 4);
  const yLo = lo - span * 0.1;
  const yHi = hi + span * 0.06;
  const base = h - PAD.b;
  const sx = (x: number) => PAD.l + ((x - first.x) / (x1 - first.x)) * (w - PAD.l - PAD.r);
  const sy = (v: number) => PAD.t + (1 - (v - yLo) / (yHi - yLo)) * (base - PAD.t);
  const socPts: Pt[] = thin(soc).map((p) => ({ x: sx(p.x), y: sy(p.y) }));
  const line = softPath(socPts);
  const lx = sx(last.x);
  const ly = sy(last.y);
  const ex = endX != null ? sx(x1) : null;
  const ey = target != null ? sy(target) : null;
  // The estimate leaves "now" as a curve: it starts with the slope the battery line had over its last stretch (the last ~24 px or so; never steeper than the way to the
  // target) and eases in level at the target, so there is no angle at the "now" dot. It still ends at the real finish time.
  const estimate = (() => {
    if (ex == null || ey == null) return "";
    const dx = ex - lx;
    const dy = ey - ly;
    const from = socPts.find((p) => p.x >= lx - Math.max(24, 0.08 * (lx - socPts[0].x))) ?? socPts[0];
    const m = lx - from.x > 1 ? (ly - from.y) / (lx - from.x) : 0;
    const rise = Math.min(0, Math.max(dy, m * dx * 0.4));
    const f = (v: number) => v.toFixed(1);
    return `M${f(lx)} ${f(ly)} C${f(lx + dx * 0.4)} ${f(ly + rise)} ${f(ex - dx * 0.35)} ${f(ey)} ${f(ex)} ${f(ey)}`;
  })();
  const k = textScale();
  // The card's answer already says the time: the pill names the level only.
  const pill = target != null ? `${Math.round(target)}%` : null;
  const startText = w >= 260 ? `Plugged in ${clock(first.x)}` : clock(first.x);
  const labelNow = lx - PAD.l > 170;
  const labelStartValue = lx - PAD.l > 90;
  const valueLeft = lx - PAD.l > 60;
  // The limit's pill sits at the top right; when "now" is close to it (a charge about to finish) the current value goes under the dot, beside the estimate, so the two never overlap.
  const pillY = Math.max((ey ?? 0) - 18, 12);
  const pillLeft = w - PAD.r - labelWidth(pill ?? "") * k;
  const nowW = Math.ceil(`${nowShown}%`.length * 8.4 * k);
  const nowBelow = pill != null && ey != null && Math.abs(ly - 12 - pillY) < 20 && (valueLeft ? lx - 10 : lx + 40) > pillLeft - 6;
  // The now value under the dot is kept inside the card's right edge.
  const nowX = nowBelow ? Math.min(lx + 8, w - PAD.r - nowW) : valueLeft ? lx - 10 : lx + 10;
  const nowY = nowBelow ? ly + 24 : Math.max(ly - 12, 12);
  const nowAnchor = valueLeft && !nowBelow ? "end" : "start";
  return (
    <div data-testid="now-charge-graph" className="flex min-w-0 flex-col">
      {/* No change yet keeps the change's line height, as the collecting header does. */}
      <GraphHead title="Battery while charging" change={gained > 0 ? `+${gained}%` : null} since={`since ${clock(first.x)}`} right={gained > 0 ? null : <span className="block text-sm">&nbsp;</span>} />
      <div ref={ref} className="h-[104px] min-w-0 min-[900px]:h-[200px]">
        {w > 0 && h > 0 && (
          <svg
            width={w}
            height={h}
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`Battery from ${startShown}% to ${nowShown}% since ${clock(first.x)}${pill && !offline ? `, charging to ${pill}` : ""}`}
            className="block overflow-visible"
          >
            <SoftDefs id={id} ink={ink} />
            {ex != null && <rect x={lx + 12} y={PAD.t + 4} width={Math.max(ex - lx - 20, 4)} height={base - PAD.t - 4} rx={28} fill={`url(#${id}-band)`} filter={`url(#${id}-soften)`} />}
            <SoftFill id={id} d={line} baseY={base} x0={socPts[0].x} x1={lx} />
            <SoftLine id={id} d={line} color={ink.line} />
            {ex != null && ey != null && (
              <>
                <path d={estimate} data-testid="now-charge-graph-estimate-line" fill="none" stroke={ink.line} strokeWidth={2.2} strokeLinecap="round" strokeDasharray="0.1 7" strokeOpacity=".8" />
                <HaloDot id={id} x={ex} y={ey} color={ink.line} />
                <Pill x={w - PAD.r} y={pillY} text={pill ?? ""} w={labelWidth(pill ?? "") * k} anchor="end" />
              </>
            )}
            <HaloDot id={id} x={socPts[0].x} y={socPts[0].y} color={ink.line} />
            <HaloDot id={id} x={lx} y={ly} color={ink.line} big pulse={pulse} />
            {labelStartValue && (
              <text x={socPts[0].x + 2} y={Math.max(socPts[0].y - 14, 12)} className="fill-neutral-300 text-xs">
                {startShown}%
              </text>
            )}
            <text x={nowX} y={nowY} textAnchor={nowAnchor} className="fill-neutral-100 text-sm font-semibold">
              {nowShown}%
            </text>
            <text x={PAD.l} y={h - 6} className="fill-neutral-500 text-xs">
              {startText}
            </text>
            {labelNow && (
              <text x={old ? lx + 6 : lx} y={h - 6} textAnchor={old ? "end" : "middle"} className="fill-neutral-500 text-xs">
                {old ? clock(last.x) : "now"}
              </text>
            )}
          </svg>
        )}
      </div>
      <PackRow cells={cells} nowMs={nowMs} sinceMs={first.x} tempUnit={tempUnit} room={series?.waited} />
    </div>
  );
}
