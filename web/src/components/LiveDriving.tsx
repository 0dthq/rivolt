// The Live page while driving (design_preview "live_v2"): the map leads, and beside it only what the Now card does not show: the battery on
// arrival and the next stop, gauges, status lights, the climb and how
// efficiency changed along the way. Only values that exist are shown. No Rivian call: the stored samples and the state the server already holds.
import { lazy, Suspense, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { backend, DETAIL_SAMPLE_LIMIT, type LiveDrive, type Vehicle, type VehicleState } from "../lib/api";
import { Card } from "./ui";
import { BarChart, LineChart } from "./charts";
import { useLiveDestination } from "./useLiveDestination";
import { destinationRoute } from "../lib/liveDestination";
import { forVehicle, upToLastSeen } from "../lib/vehicleSamples";
import { usePreferences } from "../lib/preferences";
import { fieldHidden } from "../lib/fieldSupport";
import { formatHeading } from "./LivePanel";
import { formatMoney } from "../lib/ledger";
import { clock } from "../lib/nowState";
import { CabinGraph, Line, sameRoute, UsualRoute } from "./LiveDig";
import { batteryGauge, degrees, Gauges, share, TireGauges } from "./LiveGauges";
import { Particulars, StatusCard, truckRows } from "./LiveStatus";
import { drivesAllQuery } from "../lib/activityLists";
import { retryUnlessLimit } from "../lib/proLimit";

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
  const wide = typeof window !== "undefined" && window.matchMedia?.("(min-width: 1024px)").matches;
  const mapHeight = wide ? 600 : 420;
  const cost = d?.estimated_cost ? formatMoney(d.estimated_cost, d.estimated_currency || "USD") : null;
  const stop = untilMs == null ? dest?.next_stop : undefined;
  const dist = (mi: number) => (km ? `${(mi / MI_PER_KM).toFixed(mi < 20 ? 1 : 0)} km` : `${mi.toFixed(mi < 20 ? 1 : 0)} mi`);
  const origin = rows.find((p) => p.Lat !== 0 || p.Lon !== 0);
  const speedOf = (mph: number) => (km ? mph / MI_PER_KM : mph);
  const speedUnit = km ? "km/h" : "mph";
  const speed = speedOf(state.speed_kph * MI_PER_KM);
  const top = d?.max_speed_mph ? speedOf(d.max_speed_mph) : 0;
  const effUnit = `${km ? "km" : "mi"}/kWh`;
  const effs = eff.values.filter((v): v is number => v != null && v > 0);
  const effNow = effs.length > 0 ? effs[effs.length - 1] : null;
  const effBest = effs.length > 0 ? Math.max(...effs) : 0;
  const effAvg = d?.mi_per_kwh ? (km ? d.mi_per_kwh / MI_PER_KM : d.mi_per_kwh) : null;
  // What this route has usually cost: the middle energy of earlier drives between the same two places, at today's rate.
  const history = useQuery({ ...drivesAllQuery(), retry: retryUnlessLimit(1), enabled: !!dest });
  const route = origin && dest && untilMs == null ? sameRoute(history.data ?? [], vehicle.id, { latitude: origin.Lat, longitude: origin.Lon }, { latitude: dest.lat, longitude: dest.lon }, startedMs) : [];
  const kwh = route.map((r) => r.EnergyUsedKWh).filter((v) => v > 0).sort((a, b) => a - b);
  const usualCost = kwh.length >= 3 && d?.estimated_cost && d.energy_used_kwh > 0 ? (kwh[Math.floor(kwh.length / 2)] * d.estimated_cost) / d.energy_used_kwh : null;
  const height = (m: number) => Math.round(km ? m : m * FT_PER_M).toLocaleString();
  const lengthUnit = km ? "m" : "ft";
  const heights = rows.map((p) => p.altitude_m).filter((m): m is number => typeof m === "number");
  const lowest = Math.min(...heights);
  const highest = Math.max(...heights);
  const hasRange = heights.length > 1 && highest - lowest >= 5;
  const battery = batteryGauge(state, temperatureUnit, rows, "drive");
  const average = d?.avg_speed_mph ? speedOf(d.avg_speed_mph) : 0;
  const gauges = [
    { id: "speed", title: "Speed", value: `${Math.round(speed)}`, unit: speedUnit, large: true, fraction: top > 0 ? share(speed, Math.max(top, speed)) : null, caption: top > 0 ? `of this drive's top, ${Math.round(Math.max(top, speed))}` : null },
    effNow != null && {
      id: "efficiency",
      title: "Efficiency now",
      value: effNow.toFixed(1),
      unit: effUnit,
      large: true,
      fraction: effNow / effBest,
      mark: effAvg ? share(effAvg, effBest) : null,
      caption: effAvg ? `tick: drive average ${effAvg.toFixed(1)}` : null,
      note: `full: best ${km ? "km" : "mile"} ${effBest.toFixed(1)}`,
    },
    average > 0 && { id: "average", title: "Average speed", value: `${Math.round(average)}`, unit: speedUnit, fraction: top > 0 ? share(average, top) : null, caption: top > 0 ? `of top ${Math.round(top)}` : null },
    battery,
    state.heading_deg > 0 && { id: "compass", title: "Heading", value: formatHeading(state.heading_deg).split(" ")[0], fraction: null, heading: state.heading_deg, caption: `${Math.round(state.heading_deg)}°` },
    !!state.altitude_m && {
      id: "altitude",
      title: "Altitude",
      value: height(state.altitude_m),
      unit: lengthUnit,
      fraction: hasRange ? share(state.altitude_m - lowest, highest - lowest) : null,
      caption: hasRange ? `this drive: ${height(lowest)} to ${height(highest)}` : null,
    },
    !!cost && { id: "cost", title: "Cost so far", value: cost, fraction: usualCost ? share(d!.estimated_cost!, usualCost) : null, caption: usualCost ? `of a usual trip, ${formatMoney(usualCost, d!.estimated_currency || "USD")}` : null, note: "estimate, home rate" },
  ];
  const outsideAll = fieldHidden(vehicle, "outside_temp") ? [] : rows.map((p) => p.OutsideTempC).filter((t) => Number.isFinite(t) && t !== 0);
  const particulars = [
    {
      k: "Outside, from and to",
      v: outsideAll.length > 1 && `${degrees(outsideAll[0], temperatureUnit)} to ${degrees(outsideAll[outsideAll.length - 1], temperatureUnit)}`,
      note: "weather service",
    },
    ...truckRows(state),
  ];
  const top3 = (
    <>
      <Gauges items={gauges} />
      <Line>
        <TireGauges state={state} />
        <StatusCard vehicle={vehicle} state={state} picture={false} />
      </Line>
    </>
  );
  const showClimb = climb.length > 1;
  const showEff = eff.values.length > 1;
  if (points.length === 0 && arrival == null && !stop && !showClimb && !showEff && !d) {
    return (
      <div className="space-y-3">
        {top3}
        <Card>
          <p data-testid="live-waiting" className="text-sm text-neutral-400">
            This drive shows here as it goes.
          </p>
        </Card>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      {top3}
      {(points.length > 0 || arrival != null || !!stop) && (
        <Card>
          {points.length > 0 && (
            <Suspense fallback={<div data-suspense className="animate-pulse rounded-lg bg-neutral-900/50" style={{ height: mapHeight }} />}>
              <LiveDriveMap points={points} destination={mapDest} height={mapHeight} wholeDrive />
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
      <Line>
        {showClimb && (
          <Card title="Elevation">
            <LineChart ariaLabel="Elevation over this drive" height={130} yTicks={2} xTicks={3} formatX={clock} formatY={(v) => `${Math.round(v).toLocaleString()} ${km ? "m" : "ft"}`} series={[{ points: climb, color: "#38bdf8", strokeWidth: 1.4, area: true, label: "Elevation" }]} />
          </Card>
        )}
        {showEff && (
          <Card title={`Efficiency every ${eff.size === 1 ? (km ? "km" : "mile") : `${eff.size} ${km ? "km" : "miles"}`}, ${effUnit}`}>
            <BarChart
              ariaLabel="Efficiency along this drive"
              height={130}
              data={eff.values.map((v, i) => ({ label: `${i * eff.size} to ${(i + 1) * eff.size} ${km ? "km" : "mi"}`, value: v ?? 0 }))}
              xEdges={Array.from({ length: eff.values.length + 1 }, (_, i) => (i % 2 === 0 ? String(i * eff.size) : ""))}
              formatY={(v) => v.toFixed(1)}
              formatValue={(v) => (v > 0 ? `${v.toFixed(1)} ${effUnit}` : "no reading")}
            />
          </Card>
        )}
      </Line>
      <CabinGraph samples={rows} title="Cabin temperature, this drive" />
      <Line>
        {origin && dest && untilMs == null && <UsualRoute vehicle={vehicle} from={{ latitude: origin.Lat, longitude: origin.Lon }} to={{ latitude: dest.lat, longitude: dest.lon }} startedMs={startedMs} />}
      </Line>
      <Particulars rows={particulars} />
    </div>
  );
}
