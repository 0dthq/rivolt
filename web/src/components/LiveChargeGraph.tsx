import { useMemo } from "react";
import { retryUnlessLimit } from "../lib/proLimit";
import { useQuery } from "@tanstack/react-query";
import { backend, DETAIL_SAMPLE_LIMIT, type Charge, type Sample } from "../lib/api";
import { LineChart } from "./charts";
import { displayTimeZone, isActiveCharge } from "../lib/format";
import { formatTemperature, usePreferences } from "../lib/preferences";
import { smoothGaussianTime } from "../lib/smooth";
import { useKeptRoom } from "../lib/useSettled";
import { forVehicle } from "../lib/vehicleSamples";

// The open charge's power and battery temperature over time (the battery's level is the Now card's graph), on the Live page (design_preview "live_v2"). The same curves as the charge page, read from
// the stored samples (no Rivian call), refreshed every 30 s while the tab is visible: React Query pauses an interval in a hidden tab and
// catches up when it is shown again. Only for a session that is genuinely open (isActiveCharge: an open state and a recent sample).
export const LIVE_GRAPH_REFRESH_MS = 30_000;

export const xTimeFmt = (x: number) => new Date(x).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", timeZone: displayTimeZone() });

// A power axis that snaps to a common tier, as the charge page does.
export function powerMax(peak: number): number {
  if (peak <= 0) return 12;
  for (const t of [12, 25, 60, 120, 200, 300, 400]) if (peak <= t * 0.92) return t;
  return Math.ceil((peak * 1.2) / 50) * 50;
}

// The open charge and its smoothed series, shared by the Live page's graph and the Now card's.
// `asOfMs` is the time of an old reading: a truck gone quiet mid-charge keeps its graph, judged open as of then and not as of now.
export function useOpenChargeSeries(vehicleId: string, enabled = true, asOfMs?: number) {
  const charges = useQuery<Charge[]>({
    queryKey: ["charges", "open", vehicleId],
    queryFn: () => backend.charges(5),
    retry: retryUnlessLimit(1),
    meta: { holdsPage: true },
    refetchInterval: 60_000,
    staleTime: 30_000,
    enabled,
  });
  const open = charges.data?.find((c) => c.VehicleID === vehicleId && isActiveCharge(c, asOfMs));
  const startedMs = open ? new Date(open.StartedAt).getTime() : NaN;

  const samples = useQuery<Sample[]>({
    queryKey: ["samples", "live-charge", vehicleId, open?.ID],
    enabled: enabled && !!open && Number.isFinite(startedMs),
    queryFn: () => backend.samples(new Date(startedMs - 60_000), DETAIL_SAMPLE_LIMIT, new Date(Date.now() + 60_000), vehicleId).then((r) => forVehicle(r, vehicleId)),
    retry: retryUnlessLimit(1),
    meta: { holdsPage: true },
    refetchInterval: LIVE_GRAPH_REFRESH_MS,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
  });

  const data = useMemo(() => {
    const rows = (samples.data ?? []).filter((p) => new Date(p.At).getTime() >= startedMs - 60_000);
    const at = (p: Sample) => new Date(p.At).getTime();
    const soc = smoothGaussianTime(rows.filter((p) => p.BatteryLevelPct > 0).map((p) => ({ x: at(p), y: p.BatteryLevelPct })), 30_000);
    const startPct = rows.find((p) => p.BatteryLevelPct > 0)?.BatteryLevelPct ?? null;
    const power = smoothGaussianTime(rows.filter((p) => p.ChargerPowerKW > 0).map((p) => ({ x: at(p), y: p.ChargerPowerKW })), 45_000);
    // The pack's cell temperature: absent or 0 on a row recorded while the car slept (the charge page drops the same sentinel).
    const withPack = rows.filter((p) => Number.isFinite(p.pack_temp_avg_c) && (p.pack_temp_avg_c ?? 0) !== 0);
    const last = withPack[withPack.length - 1];
    // The same readings as a line over the session (the Now card's graph draws it); the live page does not.
    const packLine = withPack.map((p) => ({ x: at(p), y: p.pack_temp_avg_c as number }));
    return { soc, power, startPct, packLine, pack: last ? { avg: last.pack_temp_avg_c as number, min: last.pack_temp_min_c, max: last.pack_temp_max_c, at: new Date(last.At).getTime() } : null };
  }, [samples.data, startedMs]);

  // Still on its way: the open charge, or its samples, not answered yet, one retry included. A read that has given up is not waited for
  // again when the next refresh asks, or its room would open and close at every one.
  const waiting = (q: { isPending: boolean; errorUpdateCount: number }) => q.isPending && q.errorUpdateCount === 0;
  const pending = enabled && (waiting(charges) || (!!open && waiting(samples)));
  // Given up with nothing to show, and still so while a later refresh is out.
  const gaveUp = (q: { errorUpdateCount: number; data?: unknown }) => q.errorUpdateCount > 0 && q.data === undefined;
  const failed = enabled && (gaveUp(charges) || (!!open && gaveUp(samples)));
  // `waited`: the page was seen with the placeholder, so later forms keep its rows. `kept`: it was seen with any graph, so the room
  // does not close. Neither may change what is on screen as it turns on.
  const waited = useKeptRoom(pending, enabled ? vehicleId : null);
  const kept = useKeptRoom(pending || !!open, enabled ? vehicleId : null);
  return { open, startedMs, pending, failed, waited, kept, ...data };
}

// A temperature axis with room around the readings, so a near-flat line reads as one.
const tempDomain = (v: number[]): [number, number] => (v.length ? [Math.floor(Math.min(...v)) - 5, Math.ceil(Math.max(...v)) + 5] : [0, 1]);

// `packShown`: the page already gives the battery's temperature, from the truck's own state; one value, in one place.
export function LiveChargeGraph({ vehicleId, packShown = false }: { vehicleId: string; packShown?: boolean }) {
  const { temperatureUnit } = usePreferences();
  const { open, startedMs, ...data } = useOpenChargeSeries(vehicleId);
  if (!open || (data.power.length < 2 && data.packLine.length < 2)) return null;
  const peak = data.power.reduce((m, p) => Math.max(m, p.y), 0);
  const deg = (c: number) => (temperatureUnit === "f" ? c * 1.8 + 32 : c);
  const fmt = (c: number | undefined) => formatTemperature(c ?? null, temperatureUnit, 0);

  // What the charge began at, beside the card's graph, which says when and at what battery level.
  const kw = (v: number) => v.toFixed(v < 10 ? 1 : 0);
  const began = [
    data.power.length > 1 && kw(data.power[0].y) !== kw(data.power[data.power.length - 1].y) ? `From ${kw(data.power[0].y)} kW` : null,
    data.packLine.length > 1 ? `battery from ${fmt(data.packLine[0].y)}` : null,
  ].filter(Boolean);
  return (
    <div data-testid="live-charge-graph" className="mt-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="text-[11px] uppercase tracking-wide text-neutral-400">This charge so far</div>
        {data.pack && !packShown ? (
          <div data-testid="live-pack-temp" className="text-xs text-neutral-300" title="Battery temperature: average, with the coolest and warmest cell group">
            <span className="text-neutral-500">Battery temperature </span>
            <span className="tabular-nums font-medium text-neutral-100">{fmt(data.pack.avg)}</span>
            {data.pack.min !== undefined && data.pack.max !== undefined && data.pack.max !== 0 ? (
              <span className="tabular-nums text-neutral-500"> · {fmt(data.pack.min)} to {fmt(data.pack.max)}</span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="mb-1 flex flex-wrap gap-3 text-[11px]">
        <span className="inline-flex items-center gap-1.5 text-neutral-400"><i className="inline-block h-0.5 w-3 rounded" style={{ background: "#f59e0b" }} />Power</span>
        {data.packLine.length > 1 ? <span className="inline-flex items-center gap-1.5 text-neutral-400"><i className="inline-block h-0.5 w-3 rounded" style={{ background: "#a78bfa" }} />Battery temperature</span> : null}
      </div>
      <LineChart
        ariaLabel="Charging power and battery temperature over this charge"
        height={180}
        series={[
          { points: data.power, color: "#f59e0b", strokeWidth: 1.4, area: true, label: "Power" },
          ...(data.packLine.length > 1 ? [{ points: data.packLine.map((p) => ({ x: p.x, y: deg(p.y) })), color: "#a78bfa", strokeWidth: 1.2, label: "Battery temperature", axis: "right" as const }] : []),
        ]}
        yDomain={[0, powerMax(peak)]}
        y2Domain={tempDomain(data.packLine.map((p) => deg(p.y)))}
        formatY={(v) => `${v.toFixed(0)} kW`}
        formatY2={(v) => `${v.toFixed(0)}°`}
        xTicks={3}
        formatX={xTimeFmt}
      />
      <p data-testid="live-charge-began" className="mt-1 text-xs text-neutral-400">
        {began.join(" · ").replace(/^b/, "B")}
      </p>
    </div>
  );
}
