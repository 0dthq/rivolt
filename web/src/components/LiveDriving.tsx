// The Live page while driving (design_preview "live_v2"): the map leads, and beside it only what the Now card does not show: the battery on
// arrival and the next stop, the climb, how efficiency changed along the way, the cost so far, the battery's temperature, a connected
// trailer and a low tire. Only values that exist are shown. No Rivian call: the stored samples and the state the server already holds.
import { lazy, Suspense, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, DETAIL_SAMPLE_LIMIT, type LiveDrive, type Vehicle, type VehicleState } from "../lib/api";
import { Card } from "./ui";
import { BarChart, LineChart } from "./charts";
import { useLiveDestination } from "./useLiveDestination";
import { destinationRoute } from "../lib/liveDestination";
import { forVehicle, upToLastSeen } from "../lib/vehicleSamples";
import { formatTemperature, usePreferences } from "../lib/preferences";
import { DriveGraph, legendNote, useDriveSeriesState } from "./DriveGraph";
import { driveSoFar, driveStats } from "./NowSlot";
import { useVehicleNow } from "../lib/useNowInputs";
import { useOutside } from "./useOutside";
import { tireWarnings } from "../lib/truckHealth";
import { formatDriveMode } from "../lib/driveMode";
import { formatHeading } from "./LivePanel";
import { formatMoney } from "../lib/ledger";
import { clock } from "../lib/nowState";

const MI_PER_KM = 0.6213711922;
const FT_PER_M = 3.2808399;

const LiveDriveMap = lazy(() => import("../map/LiveDriveMap").then((m) => ({ default: m.LiveDriveMap })));

export function LiveDrivingView({ vehicle, state, untilMs = null }: { vehicle: Vehicle; state: VehicleState; untilMs?: number | null }) {
  const { distanceUnit, temperatureUnit } = usePreferences();
  const km = distanceUnit === "km";
  const q = useQuery<LiveDrive | null>({ queryKey: ["rivian", "live-drive", vehicle.id], queryFn: () => backend.liveDrive(vehicle.id), refetchInterval: 5_000, retry: 1 });
  const d = q.data ?? null;
  const startedMs = d ? Date.parse(d.started_at) : NaN;
  const samples = useQuery({
    queryKey: ["samples", "live-drive", vehicle.id, d?.started_at],
    enabled: Number.isFinite(startedMs),
    queryFn: () => backend.samples(new Date(startedMs - 60_000), DETAIL_SAMPLE_LIMIT, new Date(Date.now() + 60_000), vehicle.id).then((r) => forVehicle(r, vehicle.id)),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
  });
  // The speed graph and the drive's figures: the Now card's own, which it leaves to this page.
  const { series, failed } = useDriveSeriesState(vehicle.id, true, startedMs, untilMs);
  const sd = useVehicleNow(vehicle.id).data?.drive ?? null;
  const outside = useOutside(vehicle, state);
  const rows = useMemo(
    () => upToLastSeen(samples.data ?? [], untilMs).filter((p) => Date.parse(p.At) >= startedMs - 60_000).sort((a, b) => Date.parse(a.At) - Date.parse(b.At)),
    [samples.data, startedMs, untilMs],
  );
  const points = useMemo(() => {
    const trail = rows.filter((p) => Number.isFinite(p.Lat) && Number.isFinite(p.Lon) && (p.Lat !== 0 || p.Lon !== 0)).map((p) => ({ lat: p.Lat, lon: p.Lon }));
    // The state's own fix is newer than the last stored sample: the truck's dot sits there.
    if (state.latitude || state.longitude) trail.push({ lat: state.latitude, lon: state.longitude });
    return trail;
  }, [rows, state.latitude, state.longitude]);
  const climb = rows.filter((p) => typeof p.altitude_m === "number").map((p) => ({ x: Date.parse(p.At), y: km ? (p.altitude_m as number) : (p.altitude_m as number) * FT_PER_M }));
  const eff = (km ? d?.efficiency?.km : d?.efficiency?.mi) ?? { size: 0, values: [] };
  const dest = useLiveDestination(vehicle.id);
  const mapDest = useMemo(() => (dest ? { lat: dest.lat, lon: dest.lon, name: dest.name, route: destinationRoute(dest) } : null), [dest]);
  // The server works it out, one figure near the destination and a range far out.
  // A truck out of signal (`untilMs`) promises nothing ahead: no arrival or next stop from an old position.
  const a = untilMs == null ? dest?.arrival : undefined;
  const arrival = a ? (a.low_pct === a.high_pct ? `${a.low_pct}%` : `${a.low_pct} to ${a.high_pct}%`) : null;
  const nearEnd = !!d && dest?.miles_left != null && dest.miles_left < d.distance_mi;
  const wide = typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches;
  const mapHeight = wide ? 600 : 420;
  const cost = d?.estimated_cost ? formatMoney(d.estimated_cost, d.estimated_currency || "USD") : null;
  const stop = untilMs == null ? dest?.next_stop : undefined;
  const dist = (mi: number) => (km ? `${(mi / MI_PER_KM).toFixed(mi < 20 ? 1 : 0)} km` : `${mi.toFixed(mi < 20 ? 1 : 0)} mi`);
  const graph = Number.isFinite(startedMs);
  const soFar = driveSoFar(sd, d ?? null, state.odometer_km / 1.609344, startedMs, untilMs);
  const figures = soFar ? driveStats(soFar, distanceUnit) : [];
  const showClimb = climb.length > 1;
  // Said quietly under the rest. The mode is under the speed graph, and the altitude is the climb chart's.
  const also = [
    !graph && state.drive_mode ? formatDriveMode(state.drive_mode) : null,
    state.heading_deg > 0 ? `Heading ${formatHeading(state.heading_deg)}` : null,
    !showClimb && state.altitude_m ? `Altitude ${Math.round(km ? state.altitude_m : state.altitude_m * FT_PER_M).toLocaleString()} ${km ? "m" : "ft"}` : null,
    state.active_driver_name?.trim() ? `Driver ${state.active_driver_name.trim()}` : null,
  ].filter(Boolean);
  const low = tireWarnings(state);
  const speed = (mph: number) => (km ? `${Math.round(mph / MI_PER_KM)} km/h` : `${Math.round(mph)} mph`);
  const facts = [
    // A truck out of signal has no speed now.
    untilMs == null ? { k: "Speed", v: speed((state.speed_kph ?? 0) * MI_PER_KM), note: "" } : null,
    ...figures.map((f) => ({ k: f.k, v: f.v, note: "" })),
    cost ? { k: "Cost so far", v: cost, note: "estimate, at your home rate" } : null,
    state.pack_temp_avg_c ? { k: "Battery temperature", v: formatTemperature(state.pack_temp_avg_c, temperatureUnit, 0), note: "" } : null,
    state.trailer_state === "present" ? { k: "Trailer", v: "Connected", note: "" } : null,
    d?.avg_speed_mph ? { k: "Average speed", v: speed(d.avg_speed_mph), note: "" } : null,
    state.cabin_temp_c ? { k: "Cabin", v: formatTemperature(state.cabin_temp_c, temperatureUnit, 0), note: "" } : null,
    outside ? { k: "Outside", v: outside, note: "" } : null,
  ].flatMap((r) => (r ? [r] : []));
  const showEff = eff.values.length > 1;
  const side = showClimb || showEff || low.length > 0 || facts.length > 0;
  const lead = points.length > 0 || graph || arrival != null || !!stop;
  if (!lead && !side) {
    return (
      <Card>
        <p data-testid="live-waiting" className="text-sm text-neutral-400">
          This drive shows here as it goes.
        </p>
      </Card>
    );
  }
  return (
    <div className={`grid items-start gap-3 ${lead && side ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""}`}>
      {lead && (
        <div className="min-w-0 space-y-3">
        {(points.length > 0 || arrival != null || !!stop) && (
        <Card>
          {points.length > 0 && (
            <Suspense fallback={<div data-suspense className="animate-pulse rounded-lg bg-neutral-900/50" style={{ height: mapHeight }} />}>
              <LiveDriveMap points={points} destination={mapDest} height={mapHeight} frameAhead={nearEnd} />
            </Suspense>
          )}
          {arrival != null ? (
            <p data-testid="live-arrival" className="mt-3 text-xl font-semibold tabular-nums text-emerald-200">
              About {arrival} <span className="text-sm font-normal text-neutral-300">on arrival, estimate</span>
            </p>
          ) : null}
          {stop ? (
            <p data-testid="live-next-stop" className="mt-1 text-sm text-neutral-300">
              Next stop: {stop.name}
              {stop.miles != null ? `, ${dist(stop.miles)}` : ""}
            </p>
          ) : null}
        </Card>
        )}
        {graph && (
          <Card>
            <DriveGraph failed={failed} series={series} startedMs={startedMs} nowMs={Date.now()} unit={distanceUnit} nowPct={state.battery_level_pct > 0 ? state.battery_level_pct : null} note={legendNote(untilMs == null ? state.gear : undefined, state.drive_mode)} old={untilMs != null} nowLabel={false} />
          </Card>
        )}
        </div>
      )}
      {side && (
        <div className="space-y-3">
          {showClimb && (
            <Card title="Elevation">
              <LineChart ariaLabel="Elevation over this drive" height={130} yTicks={2} xTicks={3} formatX={clock} formatY={(v) => `${Math.round(v).toLocaleString()} ${km ? "m" : "ft"}`} series={[{ points: climb, color: "#38bdf8", strokeWidth: 1.4, area: true, label: "Elevation" }]} />
            </Card>
          )}
          {showEff && (
            <Card title={`Efficiency every ${eff.size === 1 ? (km ? "km" : "mile") : `${eff.size} ${km ? "km" : "miles"}`}, ${km ? "km" : "mi"}/kWh`}>
              <BarChart
                ariaLabel="Efficiency along this drive"
                height={130}
                data={eff.values.map((v, i) => ({ label: `${i * eff.size} to ${(i + 1) * eff.size} ${km ? "km" : "mi"}`, value: v ?? 0 }))}
                xEdges={Array.from({ length: eff.values.length + 1 }, (_, i) => (i % 2 === 0 ? String(i * eff.size) : ""))}
                formatY={(v) => v.toFixed(1)}
                formatValue={(v) => (v > 0 ? `${v.toFixed(1)} ${km ? "km" : "mi"}/kWh` : "no reading")}
              />
            </Card>
          )}
          {low.length > 0 && (
            <div data-testid="live-low-tire" className="rounded-xl border border-amber-500/40 bg-amber-950/20 px-4 py-3 text-sm text-amber-200">
              {low.map((w) => (
                <p key={w}>{w}</p>
              ))}
            </div>
          )}
          {facts.length > 0 && (
            <Card title="So far">
              <dl className="space-y-3">
                {facts.map((r) => (
                  <div key={r.k} className="flex items-baseline justify-between gap-3">
                    <dt className="text-sm text-neutral-400">{r.k}</dt>
                    <dd className="text-right">
                      <span className="text-base font-medium tabular-nums text-neutral-100">{r.v}</span>
                      {r.note ? <span className="block text-xs text-neutral-500">{r.note}</span> : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </Card>
          )}
        </div>
      )}
      {also.length > 0 && (
        <p data-testid="live-also" className="text-xs text-neutral-500 lg:col-span-2">
          {also.join(" · ")}
        </p>
      )}
    </div>
  );
}
