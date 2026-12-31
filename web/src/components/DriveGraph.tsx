import { hadDestination, rememberDestination } from "../lib/nowCardSize";
import { retryUnlessLimit } from "../lib/proLimit";
import { useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, DETAIL_SAMPLE_LIMIT, type Sample } from "../lib/api";
import { clock } from "../lib/nowState";
import { smoothGaussianTime } from "../lib/smooth";
import type { LiveDestination } from "../lib/liveDestination";
import { formatDriveMode } from "../lib/driveMode";
import { forVehicle, upToLastSeen } from "../lib/vehicleSamples";
import { LIVE_GRAPH_REFRESH_MS } from "./LiveChargeGraph";
import { GraphHead, HALO_TEXT, HaloDot, Legend, QuietLine, SoftDefs, SoftFill, SoftLine, freeSpot, softPath, textScale, thin, useBox, useSoftId, useSoftInk, type Box, type Pt } from "./NowGraphKit";

// The Now card's graph while driving (design_preview "now_drive_graph"): the speed from the start of the drive to now as one soft line, the
// battery as a quieter second line. The series are the stored samples (the endpoint the Live page reads, no Rivian call), read at the card's own
// pace. Until there are enough samples there is no frame at all and the card is as it was.
const MIN_SPAN_MS = 90_000;
const MIN_POINTS = 4;
const PAD = { t: 18, b: 26, l: 6, r: 10 };
const MPH_TO_KMH = 1.609344;

export type DriveSeries = { speed: Pt[]; soc: Pt[]; startPct: number | null; startedMs: number; top: Pt };

// At most SERIES_POINTS readings, evenly spaced in time (read off the smoothed line, the last one exactly), so the curve through them has no
// bunches of close readings to kink on; a short series is kept as it is.
const SERIES_POINTS = 36;
function evenly(pts: Pt[]): Pt[] {
  if (pts.length <= SERIES_POINTS) return pts;
  const x0 = pts[0].x;
  const x1 = pts[pts.length - 1].x;
  const out: Pt[] = [];
  let j = 0;
  for (let i = 0; i < SERIES_POINTS; i++) {
    const x = i === SERIES_POINTS - 1 ? x1 : x0 + ((x1 - x0) * i) / (SERIES_POINTS - 1);
    while (j < pts.length - 2 && pts[j + 1].x < x) j++;
    const a = pts[j];
    const b = pts[j + 1];
    out.push({ x, y: b.x === a.x ? b.y : a.y + ((b.y - a.y) * Math.min(Math.max((x - a.x) / (b.x - a.x), 0), 1)) });
  }
  return out;
}

// The drive's series from its samples; null while there is not enough of a drive to draw.
export function driveSeries(rows: Sample[], startedMs: number, untilMs: number | null = null): DriveSeries | null {
  const at = (p: Sample) => new Date(p.At).getTime();
  const mine = upToLastSeen(rows, untilMs).filter((p) => at(p) >= startedMs - 5_000);
  const raw = mine.map((p) => ({ x: at(p), y: Math.max(p.SpeedMph || 0, 0) }));
  // The window grows with the drive (a thirtieth of it, 12 s to a minute), so a long drive is drawn as its shape and not as every reading's jitter.
  const span = raw.length > 1 ? raw[raw.length - 1].x - raw[0].x : 0;
  const speed = evenly(smoothGaussianTime(raw, Math.min(Math.max(span / 30, 12_000), 60_000)));
  const soc = smoothGaussianTime(mine.filter((p) => p.BatteryLevelPct > 0).map((p) => ({ x: at(p), y: p.BatteryLevelPct })), 30_000);
  const first = speed[0];
  const last = speed[speed.length - 1];
  if (!first || !last || speed.length < MIN_POINTS || last.x - first.x < MIN_SPAN_MS) return null;
  return { speed, soc, startPct: mine.find((p) => p.BatteryLevelPct > 0)?.BatteryLevelPct ?? null, startedMs, top: raw.reduce((m, p) => (p.y > m.y ? p : m), raw[0]) };
}

// The drive so far, read at the charge graph's pace (the line is a smoothed summary, a faster poll would only re-read the whole drive); null while the drive is not known or too short to draw.
export function useDriveSeries(vehicleId: string, enabled: boolean, startedMs: number): DriveSeries | null {
  return useDriveSeriesState(vehicleId, enabled, startedMs).series;
}

// The same, and whether the read is still on its way (the card keeps its height until it has answered).
export function useDriveSeriesState(vehicleId: string, enabled: boolean, startedMs: number, untilMs: number | null = null): { series: DriveSeries | null; pending: boolean; failed: boolean } {
  const on = enabled && Number.isFinite(startedMs);
  const q = useQuery<Sample[]>({
    queryKey: ["samples", "now-drive", vehicleId, startedMs],
    enabled: on,
    queryFn: () => backend.samples(new Date(startedMs - 30_000), DETAIL_SAMPLE_LIMIT, new Date(Date.now() + 60_000), vehicleId).then((r) => forVehicle(r, vehicleId)),
    retry: retryUnlessLimit(1),
    meta: { holdsPage: true },
    refetchInterval: LIVE_GRAPH_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 1_000,
  });
  const series = useMemo(() => (on && q.data ? driveSeries(q.data, startedMs, untilMs) : null), [on, q.data, startedMs, untilMs]);
  return { series, pending: on && q.isPending && q.errorUpdateCount === 0, failed: on && q.errorUpdateCount > 0 && q.data === undefined };
}

// Where the truck's own navigation is taking it (the endpoint's own answer: a 404 is off and nothing is shown, a 204 no trip). Read while the
// drive is on screen and nothing is kept after. `known` is false until it has answered, and when the read is off or failed: the card then
// says nothing about a destination.
export function useDriveDestination(vehicleId: string, enabled: boolean): { destination: LiveDestination | null; known: boolean; expected: boolean } {
  const q = useQuery<LiveDestination | null | "off">({
    queryKey: ["live-destination", vehicleId],
    enabled,
    queryFn: () => backend.liveDestination(vehicleId),
    refetchInterval: (query) => (query.state.data === "off" ? false : 10_000),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  const answered = enabled && q.data !== undefined && q.data !== "off";
  const has = answered ? !!q.data : null;
  useEffect(() => {
    if (has == null) return;
    rememberDestination(vehicleId, has);
  }, [has, vehicleId]);
  return { destination: answered && q.data ? (q.data as LiveDestination) : null, known: answered, expected: q.data === undefined && !q.isError && hadDestination(vehicleId) };
}

// The way to the truck's destination, by the clock: driven part solid to where the truck is, the rest dotted to a ring at the end.
export function DriveWayLine({ progress, startedMs, toGo }: { progress: number; startedMs: number; toGo: string | null }) {
  const [ref, { w }] = useBox();
  const ink = useSoftInk();
  const x = 5 + progress * Math.max(w - 10, 0);
  return (
    <div data-testid="now-way-line">
      <div ref={ref} className="h-[18px]">
        {w > 0 && (
          <svg aria-hidden width={w} height={18} viewBox={`0 0 ${w} 18`} className="block overflow-visible">
            <path d={`M1 9H${x}`} stroke={ink.line} strokeWidth="2" strokeLinecap="round" />
            {w - x > 20 && <path d={`M${x + 9} 9H${w - 11}`} stroke="currentColor" className="text-neutral-500" strokeWidth="2" strokeLinecap="round" strokeDasharray="0.1 6" />}
            <circle cx={w - 5} cy={9} r="4" fill="none" stroke="currentColor" className="text-neutral-400" strokeWidth="1.5" />
            <circle cx={x} cy={9} r="8" fill={ink.line} opacity=".3" />
            <circle cx={x} cy={9} r="4.5" fill={ink.line} />
          </svg>
        )}
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums">
        <span className="text-neutral-400">Left {clock(startedMs)}</span>
        {toGo && <span className="text-neutral-300">{toGo}</span>}
      </div>
    </div>
  );
}

// The drive mode, and the gear whenever it is not Drive (reverse, neutral, park).
export function legendNote(gear: string | undefined, mode: string | undefined): string | null {
  const g = (gear || "").toUpperCase();
  const parts = [g && g !== "D" ? ({ R: "Reverse", N: "Neutral", P: "Park" }[g] ?? g) : "", mode ? (formatDriveMode(mode) ?? "") : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

export function DriveGraph({ series, failed, startedMs, nowMs, unit, nowPct, note = null, startNamed = false, old = false, nowLabel = true }: { failed?: boolean; series: DriveSeries | null; startedMs: number; nowMs: number; unit: "mi" | "km"; nowPct: number | null; note?: string | null; startNamed?: boolean; old?: boolean; nowLabel?: boolean }) {
  const [ref, { w, h }] = useBox();
  const ink = useSoftInk();
  const id = useSoftId();
  const k = unit === "km" ? MPH_TO_KMH : 1;
  const speedUnit = unit === "km" ? "km/h" : "mph";
  if (!series) return <DriveStart startedMs={startedMs} nowMs={nowMs} unit={unit} note={note} failed={failed} />;
  const { speed, soc, startPct } = series;
  const first = speed[0];
  const last = speed[speed.length - 1];
  // The top is a real reading (the line itself is a smoothed summary), so the scale makes room for it.
  const peak = Math.max(...speed.map((p) => p.y * k), series.top.y * k, 10);
  const top = Math.ceil((peak * 1.15) / 10) * 10;
  const base = h - PAD.b;
  const sx = (x: number) => PAD.l + ((x - first.x) / (last.x - first.x)) * (w - PAD.l - PAD.r);
  const sv = (v: number) => base - (v / top) * (base - PAD.t);
  const socHi = Math.max(...soc.map((p) => p.y), 1);
  const socLo = Math.min(...soc.map((p) => p.y), socHi);
  const socSpan = Math.max(socHi - socLo, 3);
  // The battery is drawn in a band of its own height, clear of the floor: a few percent used is not a line falling to empty.
  const ss = (v: number) => PAD.t + (1 - (0.34 + 0.44 * ((v - socLo) / socSpan))) * (base - PAD.t);
  const speedPts: Pt[] = speed.map((p) => ({ x: sx(p.x), y: sv(p.y * k) }));
  const socPts: Pt[] = thin(soc).map((p) => ({ x: sx(p.x), y: ss(p.y) }));
  const line = softPath(speedPts);
  const lx = sx(last.x);
  const ly = sv(last.y * k);
  const nowSpeed = Math.round(last.y * k);
  // The change is the card's own battery figure (the ring) against the first stored reading, as the charging graph does.
  const used = nowPct != null && nowPct > 0 && startPct != null ? Math.round(startPct) - Math.round(nowPct) : null;

  // The labels: the battery's value where the drive began and its value now, each by its end of the battery line, then the top speed. None sits
  // on a line or on another label while a free spot is near.
  const scale = textScale();
  const bounds: Box = { x0: 0, y0: 0, x1: w, y1: base + 2 };
  const lines = [speedPts, socPts];
  const taken: Box[] = [{ x0: lx - 10, x1: lx + 10, y0: ly - 10, y1: ly + 10 }];
  const a = socPts[0];
  const z = socPts[socPts.length - 1];
  const named = socPts.length > 1 && startPct != null && nowPct != null && nowPct > 0 && w > 0;
  const startText = named ? `${Math.round(startPct)}%` : "";
  const endText = named ? `${Math.round(nowPct)}%` : "";
  const startAt = named ? freeSpot([16, -8, 30, -22, 44].map((dy) => ({ x: a.x + 2, y: a.y + dy })), startText, "start", scale, lines, taken, bounds) : null;
  if (startAt) taken.push(startAt.box);
  const endAt = named && nowLabel ? freeSpot([18, -10, 32, -24, 46].map((dy) => ({ x: z.x - 2, y: z.y + dy })), endText, "end", scale, lines, taken, bounds) : null;
  if (endAt) taken.push(endAt.box);
  const showTop = series.top.y * k >= 10 && series.top.x >= first.x && series.top.x < last.x - 60_000 && w > 0;
  const topText = `${Math.round(series.top.y * k)} ${speedUnit}`;
  const topX = showTop ? Math.min(Math.max(sx(series.top.x), PAD.l + 30), lx - 40) : 0;
  const topY = showTop ? Math.max(sv(series.top.y * k) - 8, 12) : 0;
  const topAt = showTop ? freeSpot([[0, 0], [0, -10], [-40, 0], [40, 0], [-70, 0], [70, 0]].map(([dx, dy]) => ({ x: topX + dx, y: topY + dy })), topText, "middle", scale, lines, taken, bounds) : null;

  return (
    <div data-testid="now-drive-graph" className="flex min-w-0 flex-col">
      <GraphHead title="This drive" change={used != null && used > 0 ? `−${used}%` : null} since={used != null && used > 0 ? "battery" : `since ${clock(series.startedMs)}`} sinceAlone testid="now-drive-change" />
      <div ref={ref} className="h-[156px] min-w-0 min-[900px]:h-[200px]">
        {w > 0 && h > 0 && (
          <svg
            width={w}
            height={h}
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`Speed since ${clock(first.x)}, ${nowSpeed} ${speedUnit} ${old ? `at ${clock(last.x)}` : "now"}, top ${Math.round(peak)} ${speedUnit}${used != null && used > 0 ? `, battery down ${used} percent` : ""}`}
            className="block overflow-visible"
          >
            <SoftDefs id={id} ink={ink} />
            <SoftFill id={id} d={line} baseY={base} x0={speedPts[0].x} x1={lx} />
            {socPts.length > 1 && <QuietLine d={softPath(socPts)} color={ink.quiet} />}
            <SoftLine id={id} d={line} color={ink.line} />
            <HaloDot id={id} x={lx} y={ly} color={ink.line} big />
            {topAt && (
              <text x={topAt.x} y={topAt.y} textAnchor="middle" data-testid="now-drive-top" className={`fill-neutral-400 text-xs ${HALO_TEXT}`} strokeWidth={4} paintOrder="stroke" strokeLinejoin="round">
                {topText}
              </text>
            )}
            {startAt && (
              <text x={startAt.x} y={startAt.y} data-testid="now-drive-soc-start" className={`fill-neutral-300 text-xs ${HALO_TEXT}`} strokeWidth={4} paintOrder="stroke">
                {startText}
              </text>
            )}
            {endAt && (
              <text x={endAt.x} y={endAt.y} textAnchor="end" data-testid="now-drive-soc-now" className={`fill-neutral-300 text-xs ${HALO_TEXT}`} strokeWidth={4} paintOrder="stroke">
                {endText}
              </text>
            )}
            <text x={PAD.l} y={h - 6} className="fill-neutral-500 text-xs">
              {w >= 260 && !startNamed ? `Left ${clock(series.startedMs)}` : clock(series.startedMs)}
            </text>
            {lx - PAD.l > 170 && (
              <text x={old ? lx + 6 : lx} y={h - 6} textAnchor={old ? "end" : "middle"} className="fill-neutral-500 text-xs">
                {old ? clock(last.x) : "now"}
              </text>
            )}
          </svg>
        )}
      </div>
      <LegendRow
        note={note}
        items={[
          { swatch: "line", color: ink.line, label: `Speed (${speedUnit})` },
          ...(socPts.length > 1 ? [{ swatch: "line" as const, color: ink.quiet, label: "Battery" }] : []),
        ]}
      />
    </div>
  );
}

// The legend, with the drive mode (and the gear when it is not Drive) quiet at the end of its row.
function LegendRow({ items, note }: { items: Parameters<typeof Legend>[0]["items"]; note: string | null }) {
  return (
    <div className="mt-1 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
      <Legend bare items={items} />
      {note && (
        <span data-testid="now-drive-mode" className="ml-auto min-w-0 text-xs text-neutral-400">
          {note}
        </span>
      )}
    </div>
  );
}

// The frame's room while the drive itself is still being read.
// `text`: the room is kept with no graph to put in it, and says why.
export function DriveGraphPlaceholder({ unit, note, text }: { unit: "mi" | "km"; note: string | null; text?: string }) {
  const ink = useSoftInk();
  return (
    <div data-testid={text ? "now-drive-failed" : "now-drive-pending"} className="flex min-w-0 flex-col">
      <GraphHead title="This drive" change={null} right={<span className="block text-sm">&nbsp;</span>} />
      <div className="flex h-[156px] items-center justify-center text-sm text-neutral-400 min-[900px]:h-[200px]">{text}</div>
      <LegendRow note={note} items={[{ swatch: "line", color: ink.line, label: `Speed (${unit === "km" ? "km/h" : "mph"})` }]} />
    </div>
  );
}

// Before there is a line to draw the frame is already there, with its header and legend, so the card keeps its height. In the first minutes of a drive it says so;
// later (the stream is down, a long gap) it says there are no readings, not that the drive just started.
export const JUST_STARTED_MS = MIN_SPAN_MS + 90_000;
function DriveStart({ startedMs, nowMs, unit, note, failed }: { startedMs: number; nowMs: number; unit: "mi" | "km"; note: string | null; failed?: boolean }) {
  const ink = useSoftInk();
  const speedUnit = unit === "km" ? "km/h" : "mph";
  const young = nowMs - startedMs < JUST_STARTED_MS;
  return (
    <div data-testid="now-drive-graph" className="flex min-w-0 flex-col">
      <GraphHead title="This drive" change={null} since={`since ${clock(startedMs)}`} sinceAlone testid="now-drive-change" />
      <div className="flex h-[156px] min-w-0 items-center justify-center min-[900px]:h-[200px]">
        <p data-testid="now-drive-just-started" className="text-sm text-neutral-400">
          {failed ? "Couldn't load this graph." : young ? "Drive just started" : "No speed readings yet"}
        </p>
      </div>
      <LegendRow note={note} items={[{ swatch: "line", color: ink.line, label: `Speed (${speedUnit})` }]} />
    </div>
  );
}
